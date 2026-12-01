# Deploying

Three parts, in order. Only the first two are needed for a working portal; the
email part adds automatic reply capture and bounce handling.

## A. Database: MongoDB Atlas

1. Create a free **M0** cluster at cloud.mongodb.com. It is a replica set, which
   the portal needs for transactions.
2. **Database Access → Custom Roles → Add**, named `i3_app`, on database `i3`.
   These are the same privileges `scripts/mongo-init.ts --app-user` grants
   locally (`APP_ACTIONS` in `scripts/setup/init.ts`):

   | Collection | Actions |
   |---|---|
   | `contact_events` | find, insert |
   | `suppressions`, `webhook_deliveries`, `login_tokens` | find, insert, update |
   | every other collection | find, insert, update, remove |

   The missing `update`/`remove` are deliberate: they make the contact timeline
   append-only and suppressions undeletable at the database level.
3. **Database Access → Add user** `i3_app` with that role (the app), and a
   second user with `readWriteAnyDatabase` + `dbAdmin` (setup only).
4. **Network Access**: allow `0.0.0.0/0`. Vercel has no fixed outbound IPs; the
   users' passwords are the protection.
5. Create the collections once, with the admin user:

   ```bash
   MONGODB_ADMIN_URI='mongodb+srv://admin:...@cluster.xxxxx.mongodb.net/' \
     pnpm tsx scripts/mongo-init.ts
   ```

   Re-run it after any change to `src/lib/schema.ts`; it is idempotent. Do not
   run `scripts/seed.ts` against production.

   **If you set the database up before December 2026, re-run it once now.**
   Email drafts added a `draft_body` field to `outreach_threads`, and the
   database rejects fields it has not been told about, so saving a draft fails
   until the validator is updated.
6. Create the active season and the first admin by hand (Atlas Data Explorer or
   `mongosh` as the admin user). Sign-in is invite-only and there is no admin
   yet to invite anyone, so this one account has to be made directly. Every
   other account is then added from **Admin → Add a person**.

   ```js
   use i3
   db.seasons.insertOne({ _id: "season-2026", name: "2026", starts_on: "2026-09-08",
     ends_on: "2026-12-18", is_active: true, created_at: new Date() })
   db.profiles.insertOne({ _id: "admin-1", email: "you@example.org",
     full_name: "Your Name", role: "admin", created_at: new Date() })
   ```

## B. App: Vercel

1. Import the repo. Set:

   ```
   MONGODB_URI=mongodb+srv://i3_app:...@cluster.xxxxx.mongodb.net/
   MONGODB_DB=i3
   SESSION_SECRET=<openssl rand -hex 32>
   APP_URL=https://portal.i3competition.com
   ```

   `MONGODB_URI` must be the `i3_app` user, never the admin one.
   `SESSION_SECRET` is required: without it, signing in fails with an error in
   production rather than falling back to a guessable default. Changing it
   signs everyone out.

   Also set `CRON_SECRET` (another `openssl rand -hex 32`). `vercel.json`
   schedules `/api/cron/reminders` once a day at 13:00 UTC to email mentor
   session reminders, and Vercel sends this secret with each call. Without it
   the endpoint refuses every request, so reminders simply do not go out.

   Sign-in links are emailed through Resend (part C). Until that is set up,
   nobody can receive one, but an admin can still use **Sign-in link** on the
   Admin page and hand the link over directly.
2. **Templates.** A new production database has no email templates. Sign in
   as admin, open **Admin → Templates** and click **Add starter templates**.
3. Add the domain `portal.i3competition.com` in Vercel and publish the CNAME it
   gives you in the domain's DNS (Wix), host `portal`.

### Optional: Google sign-in

Adds "Continue with Google" to `/login`. Still invite-only: the Google address
must belong to someone on **Admin → People**. The button stays hidden until both
variables are set.

1. console.cloud.google.com → create a project → **APIs & Services → OAuth
   consent screen**: External, app name "I³ Portal", support email, scopes
   `openid` and `email` only. Publish it (no Google review is needed for
   those two scopes).
2. **Credentials → Create credentials → OAuth client ID** → Web application.
   Authorized redirect URI: `https://<your portal domain>/api/auth/google/callback`
   (it must match `APP_URL` exactly; add the `vercel.app` one too if you use it).
3. In Vercel set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, then redeploy.

School-managed Google accounts are sometimes blocked by the district from
signing in to outside apps; those students use the emailed link instead.

## C. Email (Phase 2a)

**None of this is needed for the compose-link path** ("send from your own
email"), which works with no infrastructure whatsoever. Set it up only when you
want automatic reply capture and bounce handling.

Without `RESEND_API_KEY` the send path uses the dev transport: it runs end to
end and records everything, but no mail leaves the machine. That is the default
so a fresh checkout cannot email a real teacher by accident.

### 1. Sending domain

Use a **subdomain** — `mail.i3competition.com`. The apex already has forwarding
MX records and taking those over would break existing email.

On the subdomain, publish:

- **SPF**: `v=spf1 include:amazonses.com ~all` (whatever Resend gives you)
- **DKIM**: the CNAME records from the Resend dashboard
- **DMARC**: start at `v=DMARC1; p=none; rua=mailto:dmarc@i3competition.com`,
  then tighten to `p=quarantine` once reports look clean

**Warm up.** A brand-new subdomain sending 200 cold emails on day one gets
filtered. Start at a handful a day and raise `SEND_CAP_PER_DAY` over two weeks.

### 2. Resend

```
RESEND_API_KEY=re_...
RESEND_WEBHOOK_SECRET=whsec_...
MAIL_FROM_DOMAIN=mail.i3competition.com
APP_URL=https://your-portal-url
```

Point a Resend webhook at `POST /api/webhooks/resend` and subscribe to
`email.bounced`, `email.complained` and `email.delivery_delayed`. Signature
verification is Svix, and it **fails closed** — without the secret every event
is rejected with 401.

### 3. Inbound replies

`docs/deploy/inbound-worker.js` is a Cloudflare Email Routing Worker. Email
Routing is free and only needs MX on the subdomain.

1. Add `mail.i3competition.com` to Cloudflare, enable Email Routing.
2. Route catch-all to the Worker.
3. `wrangler secret put INBOUND_WEBHOOK_SECRET` — must match the portal's.
4. `wrangler secret put PORTAL_URL`.

Replies arrive at `r+<thread_token>@mail.i3competition.com`; the portal routes on
that token, not on the From address, because people reply from a different
address more often than you would expect.

If the domain is not on Cloudflare, Postmark inbound works the same way — POST
the parsed message to `/api/inbound` with the HMAC headers.

### 4. The one thing that will bite you

The bounce mapping in `src/lib/webhook.ts`. Only a **provably permanent** failure
may block sending; everything else — transient, undetermined, delayed — must be a
non-blocking `soft_bounce`.

Mapping a transient failure to `hard_bounce` silently deletes a reachable teacher
from recruiting forever. That is Mautic's open
[#9190](https://github.com/mautic/mautic/issues/9190) and the reason the schema
was rebuilt (`docs/ADR-002-mautic-review.md`). The database constraint cannot
save you here, because the webhook is *telling* it the bounce was hard.

If you switch providers, re-read `mapBounce()` against the new provider's bounce
taxonomy before sending anything.

### 5. Verify a real deployment

```bash
pnpm test:webhooks            # against a local dev server
```

Then, against production, send one real email to an address you control, reply to
it, and confirm the reply appears on the thread. Check the message source for
`List-Unsubscribe` and `List-Unsubscribe-Post`, and click Gmail's own
Unsubscribe link — it should opt you out in one click and the contact should
leave the follow-up queue.
