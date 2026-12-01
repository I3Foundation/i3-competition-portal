# I³ Competition Portal

Outreach CRM + mentor scheduling for the I³ Competition.
Scope in `docs/SCOPE.md`. Decisions: `docs/ADR-003-mongodb.md` (MongoDB, and
how each Postgres guarantee is kept — supersedes `docs/ADR-001-database.md`),
`docs/ADR-002-mautic-review.md` (what we take from Mautic and what we refuse).

## Run it

```bash
pnpm install
cp .env.local.example .env.local
pnpm db:up          # MongoDB in Docker, collections + indexes + demo data
pnpm dev            # http://localhost:3100
```

`pnpm db:reset` rebuilds the database from scratch. Requires Docker.

Sign-in is invite-only: an admin adds people on **Admin → People**, and they
sign in with a one-time link emailed from `/login` (or with Google, once
`GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` are set). Locally the dev mail
transport prints the link in the terminal running `pnpm dev`. Also locally
only, `/login` lists every seeded account below the form — pick one and you are
signed in as them. That picker does not exist in a production build. Two things
worth trying: open the same page as two different students (the outreach lists
differ because the access policies filter them, not the page), and try
`/admin/recruiting` as a student (you are redirected, and the underlying rows
are invisible to you even through the data layer).

| Account | Role | Sees |
|---|---|---|
| Dana Whitfield | admin | everything, plus team coverage |
| Sam Okafor / Rita Chen / Marcus Diallo | mentor | own availability and bookings |
| Jordan Rivera, Amina Khalil, Tyler Brooks | student | Northside Devs |
| Priya Nair, Luis Ortega, Grace Lim | student | Lincoln Labs |
| Devon Hayes, Sofia Marin | student | Eastview Collective |

## Look and feel

Plain CSS, no framework: design tokens (colours, radius, type) at the top of
`src/app/globals.css`, with a dark theme that follows the OS or the header
toggle. Shared pieces live in `src/components/ui.tsx` (badges, stat tiles,
bar charts, cards). Status colours come from one table in `src/lib/sheet.ts`,
so "replied" is the same green everywhere.

The admin area is a tabbed workspace: each tab is a spreadsheet
(`src/components/DataSheet.tsx`) with a summary panel on the right. The sheet
sorts, searches, filters by chip, exports CSV, remembers your view, edits some
cells in place, and runs bulk actions on ticked rows. It is presentation only:
rows arrive already filtered by the access policies.

## What works now

**Admin workspace** (`/admin`, admins only) — tabs for Overview, Recruiting,
Email, Templates, Schools, Teams, People, Businesses, Outreach and Mentors.

**Recruiting** (`/admin/recruiting`) — teachers at schools, replacing the
tracking spreadsheet. A follow-up queue of who to nudge (never contacted, or gone
quiet past N days), excluding addresses that genuinely cannot be reached. A
per-school rollup so you can see which schools are cold rather than just which
rows say "No". Contacted / replied / soft-bounce / can't-send actions inline.
Paste-import straight from Google Sheets, idempotent so re-pasting is safe.

**Suppression** — who may not be contacted, and why. A soft bounce is recorded
but keeps the contact in the queue; a hard bounce or opt-out removes them. History
is append-only, so nothing is lost on a later correction. See
`docs/ADR-002-mautic-review.md` for why this is a table rather than a column.

**Opt-out** (`/u/<token>`) — public, no sign-in. The GET only renders a
confirmation; a POST records it. An unsubscribe can never be lifted, enforced by
a database validator.

**Contact timeline** (`/contacts/<id>`) — everything that happened to one
contact: suppression history with reasons and authors, plus an append-only event
log that not even an admin can rewrite.

**Partnering** — shared business registry; claim a business before contacting it,
one team at a time; release it back to the pool; add businesses with duplicate
detection; log contacts and replies; status tracking per thread.

**Scheduling** — mentors set recurring weekly hours, publish them as bookable
slots, block individual dates, and store their own meeting link; teams browse
mentors and book; either side can cancel, which reopens the slot.

**Templates and drafts** — prefilled emails per audience (teachers, business
owners) with `{{first_name}}`, `{{org_name}}`, `{{sender_name}}`; a starter set
is one click away on the Templates tab. Any email can be saved as a draft.
Organisers tick teachers on Recruiting and choose **Draft emails** to get one
personalised draft each, then review and send them from the Email tab.

**Booking emails** — a confirmation to the team and the mentor when a slot is
booked, a notice when it is cancelled, and a reminder the day before (Vercel
Cron calls `/api/cron/reminders` daily). Each goes out at most once.

**Email** (Phase 2a) — compose from an editable template, then pick how it goes
out:

- **From the portal** — sent as *Student Name (I³ Competition)* from our domain.
  Replies come back to a per-thread address and attach themselves automatically;
  bounces and spam complaints arrive by webhook and become suppressions, with
  transient failures recorded as non-blocking. One-click unsubscribe per
  RFC 8058. Daily send cap per team.
- **From your own email** — opens Gmail or the default mail app with everything
  prefilled, sent from the student's real address. Far better odds of reaching a
  school district inbox, but replies land in their inbox rather than the portal,
  so they get logged by hand. Needs no infrastructure at all.

Both are offered on every contact with the tradeoff spelled out, and both are
blocked for a suppressed contact — an opt-out means nobody emails them, not just
the portal.

Without `RESEND_API_KEY` the send path uses a **dev transport**: everything runs
and is recorded, but no mail leaves the machine. That is the default, so a fresh
checkout cannot email a real teacher by accident. See `docs/deploy/README.md`
to go live.

## Not built yet

AI reply triage (2b), multi-step follow-up sequences, server-side paging for
the sheets (not needed at a few hundred rows). `docs/SCOPE.md` has the phasing.

## Tests

```bash
pnpm test            # constraints + authorization, against a throwaway MongoDB
pnpm test:webhooks   # HTTP-level: signatures, replay, routing, opt-out (needs db:up + dev)
```

`pnpm test` needs no Docker: each suite starts its own one-node replica set
(the first run downloads a `mongod` binary). `tests/constraints.test.ts` checks
the indexes and validators as the superuser; `tests/authz.test.ts` is the old
RLS suite, run as the restricted `i3_app` user through the same code pages use.

## Code layout

```
src/app/
  layout.tsx            document shell only
  (public)/             no sign-in: /login, /u/<token> opt-out
  (app)/                signed in; layout.tsx is the header + nav (src/lib/nav.ts)
    page.tsx            home
    businesses/ outreach/ contacts/ mentors/ bookings/ availability/
    admin/              admin only; layout.tsx is the tab bar, one folder per tab
  api/                  webhooks, one-click unsubscribe, Google sign-in, reminder cron
```

Each route folder has `page.tsx` (reads and renders) and, if it has forms,
`actions.ts` (the server actions). Conventions:

- Every page and every action starts with `requireUser()` or
  `requireRole(...)` from `src/lib/session.ts`. An action is its own POST
  endpoint and never runs the page or layout check, so it must guard itself.
  Every export of an `actions.ts` file is reachable this way; keep helpers
  unexported.
- Actions report back with `flash(path, 'msg' | 'err', text)` (`src/lib/flash.ts`);
  pages render it with `<Flash>` (`src/components/Flash.tsx`).

## How authorization works

MongoDB has no row-level security, so the policies live in `src/lib/authz.ts`
and pages reach data only through `table(ctx, name)`, which applies them —
including inside every `$lookup`. Pages still issue unfiltered queries:
`table(c, 'outreach_threads').find()` returns only the caller's rows because of
the policy, not because the page filtered them. `withUser()` in `src/lib/db.ts`
opens one transaction per call and resolves who the caller is.

Two things will silently void this model:

- reading through `ctx.db` instead of `table()` — `tests/authz.test.ts` fails
  if a file under `src/app` does
- connecting as an admin user instead of `i3_app`, which loses the database-side
  guarantee that the contact timeline is append-only

`docs/ADR-003-mongodb.md` has the full mapping from the old Postgres rules.

## Deploying

`docs/deploy/README.md`: MongoDB Atlas, then Vercel, then (optionally) email.
