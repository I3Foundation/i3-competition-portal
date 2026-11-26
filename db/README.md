# Database

MongoDB. The definitions live in code, not in this folder:

- `src/lib/schema.ts` — every collection: validator, indexes, collation, defaults.
- `src/lib/authz.ts` — who may read and write what (replaces row-level security),
  plus foreign-key checks and cascades.
- `src/lib/system.ts` — the narrow operations that bypass policy (opt-out,
  webhooks, `isSuppressed`, slot generation).
- `scripts/mongo-init.ts` — applies `schema.ts` to a database. Idempotent.
- `scripts/seed.ts` — demo data. Local only.

The Postgres version (`schema.sql`, `policies.sql`, `functions.sql` and their
SQL test suites) is in git history; `docs/ADR-003-mongodb.md` maps every rule
it had to where it lives now.

## Running the tests

```bash
pnpm test
```

No Docker needed: each suite starts its own one-node replica set with auth on.
`tests/constraints.test.ts` runs as the superuser and checks the database rules
alone; `tests/authz.test.ts` runs as the restricted `i3_app` user and checks the
policies, the way pages see them.

## What the database guarantees, so application code doesn't have to

| # | Guarantee | Enforced by |
|---|---|---|
| 1 | One team can hold a business at a time | `claims_one_active_per_org` (partial unique index) |
| 2 | A released business returns to the pool | same index, scoped to `status: 'active'` |
| 3 | No duplicate contact email per season | `contacts_unique_email` (partial unique index) |
| 3b | Case variants collide too | case-insensitive collection collation |
| 3c | One school cannot be entered twice in different casing | collation + unique `(season_id, kind, name)` |
| 4 | A student is on one team per season | unique `(profile_id, season_id)` |
| 4b | A contact's season always matches its organisation's | copied from the parent on insert (`derive()` in `authz.ts`) |
| 5 | A slot cannot be double-booked | unique `bookings.slot_id` |
| 6 | Exactly one active season | `seasons_one_active` (partial unique index) |
| 7 | A confirmation/reminder sends once | unique `(booking_id, kind)` |
| 8 | Deleting a school removes its teachers | `deleteWithCascade()` in `authz.ts` |
| 9 | An unsubscribe can never be lifted | `unsubscribe_is_final` clause in the suppressions validator |
| 10 | A soft bounce can never block sending | `blocks_matches_reason` clause in the validator |
| 11 | A hard bounce / unsubscribe always blocks | `blocks_matches_reason` clause in the validator |
| 12 | Deleting a contact removes its suppressions and events | `deleteWithCascade()`; admin connection only, see below |
| 13 | The contact timeline cannot be edited or erased | the `i3_app` database role has no update/remove on `contact_events` |

Rows 1–7 and 9–11 are race-condition-proof because MongoDB itself enforces
them. Two students clicking "claim" on the same bakery at the same instant
cannot both win.

Row 12: the app's role cannot delete timeline or suppression rows, so erasing a
contact cannot run through the app. No page does it; an erasure request is a
maintenance job run with the admin connection.

## Why suppression is a collection

A single mutable `email_status` field could not distinguish a dead address from
a full mailbox, so one temporary failure removed a teacher from the follow-up
queue permanently — the same defect as Mautic's open
[#9190](https://github.com/mautic/mautic/issues/9190). It also destroyed history
on every write.

`suppressions` keeps reason, channel, author and timestamp per row, and the
`blocks_matches_reason` validator ties `blocks` to `reason`, so a blocking soft
bounce cannot be stored at all. `isSuppressed()` in `src/lib/system.ts` is the
only place that decides whether someone is contactable; the follow-up queue, the
school rollup, the admin dashboard and the send path all call it.
`tests/authz.test.ts` carries the permanent regression test: insert a soft
bounce, assert the contact is still queued; insert a hard bounce, assert they
are not.
