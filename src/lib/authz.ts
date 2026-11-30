import type { AggregateOptions, Document, Filter, FindOptions, UpdateFilter } from 'mongodb';
import type { Ctx } from './db';
import { type CollectionName, type Row, withDefaults } from './schema';

/**
 * Authorization. This file is the replacement for row-level security.
 *
 * Under Postgres every policy in db/policies.sql was applied by the database to
 * every query, so a page could not forget one. MongoDB has nothing equivalent,
 * so the same policies live here and the guarantee becomes: pages reach
 * collections ONLY through `table(ctx, name)`. tests/authz.test.ts re-runs the
 * old RLS suite against this file, and also fails if a page touches `ctx.db`.
 *
 * Each policy is a filter, because that is what an RLS policy is:
 *
 *  - read    rows a SELECT may see (USING)
 *  - insert  what a new row must satisfy (WITH CHECK)
 *  - update  rows an UPDATE may touch, and what they must still satisfy after
 *  - remove  rows a DELETE may touch
 *
 * A missing entry means denied, as a table with RLS and no policy was. Writes
 * are checked AFTER they land, by re-reading the row through the policy filter,
 * inside the transaction; a failed check throws and the transaction rolls back.
 * That evaluates the check against the real stored row, defaults included,
 * which is what Postgres did.
 */

const NONE: Filter<Row> = { _id: { $in: [] } };
const ALL: Filter<Row> = {};

type PolicyFilter = (c: Ctx) => Filter<Row> | Promise<Filter<Row>>;
type Policy = { read?: PolicyFilter; insert?: PolicyFilter; update?: PolicyFilter; remove?: PolicyFilter };

const signedIn = (c: Ctx) => c.user !== null;
const isAdmin = (c: Ctx) => c.user?.role === 'admin';
const myTeam = (c: Ctx) => c.user?.teamId ?? null;

// Raw lookups the policies depend on: the subqueries inside the old USING
// clauses. They deliberately bypass policy, as SQL subqueries inside a
// security definer helper did.
async function ids(c: Ctx, name: CollectionName, filter: Filter<Row>, field = '_id') {
  const rows = await c.db.collection<Row>(name)
    .find(filter, { session: c.session, projection: { [field]: 1 } }).toArray();
  return rows.map((r) => r[field] as string);
}
const claimedOrgIds = (c: Ctx) =>
  ids(c, 'claims', { status: 'active', team_id: myTeam(c) }, 'organization_id');
const myThreadIds = (c: Ctx) => ids(c, 'outreach_threads', { team_id: myTeam(c) });

const adminOnly: PolicyFilter = (c) => (isAdmin(c) ? ALL : NONE);
const publicRoster: Policy = {
  read: () => ALL, insert: adminOnly, update: adminOnly, remove: adminOnly,
};
/** Mentor-owned scheduling rows: readable by all, writable by their mentor. */
const mentorOwned = (field: string): Policy => {
  const own: PolicyFilter = (c) =>
    isAdmin(c) ? ALL : signedIn(c) ? { [field]: c.user!.id } : NONE;
  return { read: () => ALL, insert: own, update: own, remove: own };
};
/** Team-private rows: the owning team, or an admin. Null team = admin only. */
const teamOwned: PolicyFilter = (c) =>
  isAdmin(c) ? ALL : myTeam(c) ? { team_id: myTeam(c) } : NONE;

export const POLICIES: Record<CollectionName, Policy> = {
  profiles: publicRoster,
  seasons: publicRoster,
  teams: publicRoster,
  team_members: publicRoster,

  // The school side (recruiting) is organiser work: students see businesses only.
  organizations: {
    read: (c) => (isAdmin(c) ? ALL : signedIn(c) ? { kind: 'business' } : NONE),
    insert: (c) => (isAdmin(c) ? ALL : signedIn(c) ? { kind: 'business' } : NONE),
    // Only the team currently holding the claim may edit a business.
    update: async (c) => (isAdmin(c) ? ALL : { _id: { $in: await claimedOrgIds(c) } }),
    remove: adminOnly,
  },

  // Contacts inherit their organisation's visibility.
  contacts: {
    read: (c) => (isAdmin(c) ? ALL : signedIn(c) ? { org_kind: 'business' } : NONE),
    insert: (c) => (isAdmin(c) ? ALL
      : signedIn(c) ? { kind: 'business_owner', org_kind: 'business' } : NONE),
    update: async (c) => (isAdmin(c) ? ALL : { organization_id: { $in: await claimedOrgIds(c) } }),
    remove: adminOnly,
  },

  // Admins see all; a team sees those for a business it currently holds.
  // Lifting is the only mutation, admin only, and nothing may delete.
  suppressions: {
    read: async (c) => (isAdmin(c) ? ALL
      : { contact_id: { $in: await ids(c, 'contacts', { organization_id: { $in: await claimedOrgIds(c) } }) } }),
    insert: async (c) => (isAdmin(c) ? ALL
      : { contact_id: { $in: await ids(c, 'contacts', { organization_id: { $in: await claimedOrgIds(c) } }) } }),
    update: adminOnly,
  },

  // Append-only: no update or remove policy, for admins included. The database
  // role enforces the same thing underneath (scripts/mongo-init.ts).
  contact_events: {
    read: async (c) => (isAdmin(c) ? ALL : signedIn(c)
      ? { contact_id: { $in: await ids(c, 'contacts', { org_kind: 'business' }) } } : NONE),
    insert: (c) => (signedIn(c) ? ALL : NONE),
  },

  // Who holds which business is public to the cohort; that visibility IS dedupe.
  claims: {
    read: (c) => (signedIn(c) ? ALL : NONE),
    insert: teamOwned,
    update: teamOwned,
  },

  // Message content is private to the owning team. Recruiting threads have a
  // null team_id, so only admins match them.
  outreach_threads: { read: teamOwned, insert: teamOwned, update: teamOwned, remove: teamOwned },
  messages: (() => {
    const own: PolicyFilter = async (c) => (isAdmin(c) ? ALL
      : myTeam(c) ? { thread_id: { $in: await myThreadIds(c) } } : NONE);
    return { read: own, insert: own, update: own, remove: own };
  })(),
  classifications: (() => {
    const own: PolicyFilter = async (c) => (isAdmin(c) ? ALL : myTeam(c)
      ? { _id: { $in: await ids(c, 'messages', { thread_id: { $in: await myThreadIds(c) } }) } } : NONE);
    return { read: own, insert: own, update: own, remove: own };
  })(),
  send_log: { read: teamOwned, insert: teamOwned, update: teamOwned, remove: teamOwned },

  mentor_profiles: mentorOwned('_id'),
  availability_rules: mentorOwned('mentor_id'),
  availability_exceptions: mentorOwned('mentor_id'),
  slots: mentorOwned('mentor_id'),

  // Visible to the team that booked and the mentor being booked. No delete:
  // a booking is cancelled, not erased.
  bookings: {
    read: async (c) => {
      if (isAdmin(c)) return ALL;
      if (!signedIn(c)) return NONE;
      const mySlots = await ids(c, 'slots', { mentor_id: c.user!.id });
      return { $or: [{ team_id: myTeam(c) ?? { $in: [] } }, { slot_id: { $in: mySlots } }] };
    },
    insert: teamOwned,
    update: teamOwned,
  },

  notifications: { read: adminOnly, insert: adminOnly, update: adminOnly, remove: adminOnly },

  email_templates: {
    read: (c) => (signedIn(c) ? ALL : NONE),
    insert: adminOnly, update: adminOnly, remove: adminOnly,
  },

  // Raw provider payloads. No policy at all: only src/lib/system.ts reaches it.
  webhook_deliveries: {},

  // Sign-in tokens. Same: no policy, only src/lib/system.ts reaches it.
  login_tokens: {},
};

// ------------------------------------------------------------- foreign keys

type Fk = { field: string; parent: CollectionName; onDelete: 'cascade' | 'set null' | 'restrict' };

/** Every reference the old schema declared, so inserts and deletes keep their meaning. */
const FKS: Partial<Record<CollectionName, Fk[]>> = {
  teams: [{ field: 'season_id', parent: 'seasons', onDelete: 'cascade' }],
  team_members: [
    { field: 'team_id', parent: 'teams', onDelete: 'cascade' },
    { field: 'profile_id', parent: 'profiles', onDelete: 'cascade' },
  ],
  organizations: [
    { field: 'season_id', parent: 'seasons', onDelete: 'cascade' },
    { field: 'added_by', parent: 'profiles', onDelete: 'set null' },
  ],
  contacts: [
    { field: 'organization_id', parent: 'organizations', onDelete: 'cascade' },
    { field: 'added_by', parent: 'profiles', onDelete: 'set null' },
  ],
  suppressions: [
    { field: 'contact_id', parent: 'contacts', onDelete: 'cascade' },
    { field: 'created_by', parent: 'profiles', onDelete: 'set null' },
    { field: 'lifted_by', parent: 'profiles', onDelete: 'set null' },
  ],
  contact_events: [
    { field: 'contact_id', parent: 'contacts', onDelete: 'cascade' },
    { field: 'actor_id', parent: 'profiles', onDelete: 'set null' },
  ],
  claims: [
    { field: 'organization_id', parent: 'organizations', onDelete: 'cascade' },
    { field: 'team_id', parent: 'teams', onDelete: 'cascade' },
    { field: 'claimed_by', parent: 'profiles', onDelete: 'set null' },
  ],
  outreach_threads: [
    { field: 'contact_id', parent: 'contacts', onDelete: 'cascade' },
    { field: 'team_id', parent: 'teams', onDelete: 'cascade' },
    { field: 'sender_id', parent: 'profiles', onDelete: 'restrict' },
  ],
  messages: [{ field: 'thread_id', parent: 'outreach_threads', onDelete: 'cascade' }],
  classifications: [{ field: '_id', parent: 'messages', onDelete: 'cascade' }],
  send_log: [
    { field: 'team_id', parent: 'teams', onDelete: 'cascade' },
    { field: 'sender_id', parent: 'profiles', onDelete: 'set null' },
  ],
  email_templates: [{ field: 'season_id', parent: 'seasons', onDelete: 'cascade' }],
  mentor_profiles: [{ field: '_id', parent: 'profiles', onDelete: 'cascade' }],
  availability_rules: [
    { field: 'mentor_id', parent: 'profiles', onDelete: 'cascade' },
    { field: 'season_id', parent: 'seasons', onDelete: 'cascade' },
  ],
  availability_exceptions: [{ field: 'mentor_id', parent: 'profiles', onDelete: 'cascade' }],
  slots: [
    { field: 'mentor_id', parent: 'profiles', onDelete: 'cascade' },
    { field: 'season_id', parent: 'seasons', onDelete: 'cascade' },
  ],
  bookings: [
    { field: 'slot_id', parent: 'slots', onDelete: 'cascade' },
    { field: 'team_id', parent: 'teams', onDelete: 'cascade' },
    { field: 'booked_by', parent: 'profiles', onDelete: 'restrict' },
  ],
  notifications: [{ field: 'booking_id', parent: 'bookings', onDelete: 'cascade' }],
  login_tokens: [
    { field: 'profile_id', parent: 'profiles', onDelete: 'cascade' },
    { field: 'created_by', parent: 'profiles', onDelete: 'set null' },
  ],
};

export class AuthzError extends Error {
  name = 'AuthzError';
  constructor(public collection: string, op: string) {
    super(`${op} on ${collection} denied by policy`);
  }
}
export class ForeignKeyError extends Error {
  name = 'ForeignKeyError';
}

async function checkReferences(c: Ctx, name: CollectionName, doc: Document) {
  for (const fk of FKS[name] ?? []) {
    const v = doc[fk.field];
    if (v === null || v === undefined) continue;
    const n = await c.db.collection<Row>(fk.parent).countDocuments({ _id: v }, { session: c.session, limit: 1 });
    if (!n) throw new ForeignKeyError(`${name}.${fk.field} references a missing ${fk.parent} (${v})`);
  }
}

/**
 * Fields copied from the parent rather than trusted from input. These replace
 * the composite foreign keys that forced a contact's season to match its
 * organisation's, and a member's season to match their team's.
 */
async function derive(c: Ctx, name: CollectionName, doc: Document): Promise<Document> {
  const get = (parent: CollectionName, id: unknown) =>
    c.db.collection<Row>(parent).findOne({ _id: id as string }, { session: c.session });
  if (name === 'contacts') {
    const org = await get('organizations', doc.organization_id);
    if (!org) throw new ForeignKeyError(`contacts.organization_id references a missing organization`);
    return { ...doc, season_id: org.season_id, org_kind: org.kind };
  }
  if (name === 'team_members') {
    const team = await get('teams', doc.team_id);
    if (!team) throw new ForeignKeyError(`team_members.team_id references a missing team`);
    return { ...doc, season_id: team.season_id };
  }
  return doc;
}

/** Deletes `idList` from `name`, applying every cascade / set null / restrict. */
async function deleteWithCascade(c: Ctx, name: CollectionName, idList: string[]): Promise<number> {
  if (idList.length === 0) return 0;
  const s = { session: c.session };
  for (const [child, fks] of Object.entries(FKS) as [CollectionName, Fk[]][]) {
    for (const fk of fks) {
      if (fk.parent !== name) continue;
      const ref = { [fk.field]: { $in: idList } };
      if (fk.onDelete === 'restrict') {
        if (await c.db.collection<Row>(child).countDocuments(ref, { ...s, limit: 1 })) {
          throw new ForeignKeyError(`cannot delete ${name}: still referenced by ${child}.${fk.field}`);
        }
      } else if (fk.onDelete === 'set null') {
        await c.db.collection<Row>(child).updateMany(ref, { $set: { [fk.field]: null } }, s);
      } else {
        await deleteWithCascade(c, child, await ids(c, child, ref));
      }
    }
  }
  const { deletedCount } = await c.db.collection<Row>(name).deleteMany({ _id: { $in: idList } }, s);
  return deletedCount;
}

// ------------------------------------------------------------------ access

const and = (...fs: Filter<Row>[]): Filter<Row> => {
  const parts = fs.filter((f) => Object.keys(f).length > 0);
  return parts.length === 0 ? {} : parts.length === 1 ? parts[0] : { $and: parts };
};

async function policyFilter(c: Ctx, name: CollectionName, op: keyof Policy) {
  const p = POLICIES[name][op];
  return p ? await p(c) : NONE;
}

/**
 * Adds the target collection's read policy inside every $lookup, recursively,
 * so a join can never reveal rows the joined collection's policy hides.
 * Stages that read other collections without a $lookup are refused outright.
 */
async function guardPipeline(c: Ctx, pipeline: Document[]): Promise<Document[]> {
  const out: Document[] = [];
  for (const stage of pipeline) {
    const op = Object.keys(stage)[0];
    if (['$unionWith', '$graphLookup', '$out', '$merge', '$documents'].includes(op)) {
      throw new Error(`${op} is not supported through table(); add it to authz.ts deliberately`);
    }
    if (op === '$lookup') {
      const l = stage.$lookup as Document;
      const from = l.from as CollectionName;
      out.push({ $lookup: {
        ...l,
        pipeline: [{ $match: await policyFilter(c, from, 'read') }, ...await guardPipeline(c, l.pipeline ?? [])],
      } });
    } else if (op === '$facet') {
      const facets: Document = {};
      for (const [k, sub] of Object.entries(stage.$facet as Record<string, Document[]>)) {
        facets[k] = await guardPipeline(c, sub);
      }
      out.push({ $facet: facets });
    } else {
      out.push(stage);
    }
  }
  return out;
}

/**
 * A collection seen through its policies. This is the only way pages should
 * touch data. Results use the stored field names; `_id` is the row id.
 */
export function table<T extends Document = Row>(c: Ctx, name: CollectionName) {
  const col = c.db.collection<Row>(name);
  const s = { session: c.session };

  async function find(filter: Filter<Row> = {}, opts: FindOptions = {}): Promise<T[]> {
    return (await col.find(and(filter, await policyFilter(c, name, 'read')), { ...opts, ...s }).toArray()) as unknown as T[];
  }

  /** Re-reads written rows through `op`'s policy; throws (and so rolls back) if any fail. */
  async function assertStillAllowed(op: 'insert' | 'update', idList: string[]) {
    if (idList.length === 0) return;
    const ok = await col.countDocuments(and({ _id: { $in: idList } }, await policyFilter(c, name, op)), s);
    if (ok !== idList.length) throw new AuthzError(name, op);
  }

  return {
    find,

    async findOne(filter: Filter<Row> = {}, opts: FindOptions = {}): Promise<T | null> {
      return (await find(filter, { ...opts, limit: 1 }))[0] ?? null;
    },

    async count(filter: Filter<Row> = {}): Promise<number> {
      return col.countDocuments(and(filter, await policyFilter(c, name, 'read')), s);
    },

    async aggregate<R = T>(pipeline: Document[], opts: AggregateOptions = {}): Promise<R[]> {
      const guarded = [{ $match: await policyFilter(c, name, 'read') }, ...await guardPipeline(c, pipeline)];
      return (await col.aggregate(guarded, { ...opts, ...s }).toArray()) as R[];
    },

    /** INSERT ... RETURNING *: applies defaults, checks references and policy. */
    async insert(doc: Document): Promise<T> {
      const row = withDefaults(name, await derive(c, name, doc));
      await checkReferences(c, name, row);
      await col.insertOne(row, s);
      await assertStillAllowed('insert', [row._id]);
      return row as unknown as T;
    },

    /**
     * UPDATE ... RETURNING *. Only rows the update policy allows are touched
     * (others are silently skipped, as RLS did), and every touched row must
     * still satisfy the policy afterwards.
     */
    async update(filter: Filter<Row>, update: UpdateFilter<Row>,
                 opts: { one?: boolean; sort?: FindOptions['sort'] } = {}): Promise<T[]> {
      const target = await col.find(and(filter, await policyFilter(c, name, 'update')),
        { ...s, projection: { _id: 1 }, sort: opts.sort, limit: opts.one ? 1 : 0 }).toArray();
      const idList = target.map((r) => r._id as unknown as string);
      if (idList.length === 0) return [];
      if (update.$set) await checkReferences(c, name, update.$set as Document);
      await col.updateMany({ _id: { $in: idList } }, update, s);
      await assertStillAllowed('update', idList);
      return (await col.find({ _id: { $in: idList } }, s).toArray()) as unknown as T[];
    },

    /** DELETE, with the old schema's cascades. Returns the number of rows removed. */
    async remove(filter: Filter<Row>): Promise<number> {
      const target = await col.find(and(filter, await policyFilter(c, name, 'remove')),
        { ...s, projection: { _id: 1 } }).toArray();
      return deleteWithCascade(c, name, target.map((r) => r._id as unknown as string));
    },
  };
}

/**
 * An insert with defaults and reference checks but NO policy, for
 * src/lib/system.ts and scripts only: the old security definer functions.
 */
export async function insertBypassingPolicy(c: Ctx, name: CollectionName, doc: Document): Promise<Document> {
  const row = withDefaults(name, await derive(c, name, doc));
  await checkReferences(c, name, row);
  await c.db.collection<Row>(name).insertOne(row, { session: c.session });
  return row;
}

/** A delete with cascades but NO policy. Scripts and tests only. */
export async function removeBypassingPolicy(c: Ctx, name: CollectionName, filter: Filter<Row>) {
  return deleteWithCascade(c, name, await ids(c, name, filter));
}
