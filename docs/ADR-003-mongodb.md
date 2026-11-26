# ADR-003: MongoDB, superseding ADR-001

**Status:** accepted · **Date:** 2026-10-13 · **Supersedes:** ADR-001

## Decision

The portal runs on MongoDB (Atlas in production, a one-node replica set in
Docker locally) instead of Postgres. This was a project decision made with
ADR-001's tradeoffs in view; this record is about what that costs and how
each lost guarantee is now kept.

## What moved where

ADR-001's objection was not that MongoDB cannot enforce rules — 8 of its 11
integrity tests passed — but that the three failures and, above all, row-level
security have no MongoDB equivalent. Each one now has a named home:

| Guarantee | Under Postgres | Under MongoDB |
|---|---|---|
| Uniqueness rules (one active claim, one booking per slot, one team per student, case-insensitive email/name, webhook dedupe…) | unique / partial unique indexes | the same, as unique / partial unique indexes (`src/lib/schema.ts`) |
| Enums, NOT NULL, CHECKs (`blocks_matches_reason`, `unsubscribe_is_final`, weekday range, end > start) | column types and CHECK constraints | collection `$jsonSchema` validators, `additionalProperties: false` |
| Case-insensitive text (`citext`) | column type | case-insensitive default collation on profiles, organizations, contacts |
| Contact's / member's season matches its parent's (composite FKs) | composite foreign keys | copied from the parent on every insert, never taken from input (`derive()` in `src/lib/authz.ts`) |
| No row pointing at a missing parent | foreign keys | checked on insert by `table().insert()` |
| Cascades, set null, restrict | `on delete …` | `deleteWithCascade()` in `src/lib/authz.ts`, from one FK table |
| Who may read and write what | **RLS, enforced by the database on every query** | **`POLICIES` in `src/lib/authz.ts`, enforced by `table()`** |
| Contact timeline is append-only, suppressions cannot be deleted | no UPDATE/DELETE policy | the app's database role has no `update`/`remove` on those collections — still enforced by the database |
| `security definer` functions (opt-out, webhooks, `is_suppressed`…) | `db/functions.sql` | `src/lib/system.ts` |

## The real cost: authorization is now application code

Under RLS a page could not forget a policy. Now it can, by calling `ctx.db`
directly instead of `table(ctx, name)`. The mitigations:

- `table()` applies the read policy to every query **and to every `$lookup`
  inside an aggregation, recursively**, so a join cannot reveal rows the
  joined collection hides. Stages that read other collections in ways it
  cannot guard (`$unionWith`, `$graphLookup`, `$out`, `$merge`) are refused.
- Writes are checked after they land, by re-reading the row through the policy
  inside the transaction; a failure rolls the transaction back. This evaluates
  the stored row with its defaults, as `WITH CHECK` did.
- `tests/authz.test.ts` re-runs every case from the old `rls-tests.sql`, and
  fails if any file under `src/app` touches `ctx.db` or a raw collection.
- The append-only rules are enforced by the database role as well, so they hold
  even against code that goes around `table()`.

Anything new that reads data must go through `table()`; anything that must
bypass policy (as `security definer` did) belongs in `src/lib/system.ts`, kept
narrow and covered by a test.

## Smaller consequences

- **Transactions need a replica set.** Atlas always is one; local Docker runs
  `--replSet rs0`. A duplicate-key error aborts the transaction, so code that
  expects a duplicate checks first or upserts (`recordWebhook`, slot
  generation) instead of catching inside the transaction.
- **Deleting a contact is a maintenance job.** The app role cannot delete
  timeline or suppression rows, so a cascade from a contact fails under it.
  Under Postgres the cascade silently overrode that. No page deletes contacts;
  an erasure request is run with the admin connection.
- **Near-duplicate business names** (pg_trgm `similarity()`) are computed in the
  app (`src/lib/similarity.ts`, same algorithm). Fine at registry scale; Atlas
  Search would replace it at thousands of rows.
- **Timezone maths** (`at time zone`) is `src/lib/tz.ts`, on `Intl`.
- **Postgres-sorted enums** (status lists) are sorted by declaration order in
  the app.

## Behaviour deliberately kept, including known gaps

The port is one-to-one; these predate it and are unchanged: the daily send cap
and the opt-out/bounce idempotency are read-then-write and can race; a
cancelled booking keeps its slot reserved (unique `slot_id`); a student's
booking or cancellation does not update `slots.status`, because the slots
policy only lets the mentor write it.

## Fixed in passing

- The old `profiles_self` policy let any user set their own `role` to `admin`.
  It was not ported; no page used it.
- `currentUser()` did not actually limit team membership to the active season.
  It now does, through `withUser()`.
