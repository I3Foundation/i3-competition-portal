import { randomBytes, randomUUID } from 'node:crypto';
import type { CreateIndexesOptions, Document, IndexSpecification } from 'mongodb';

/**
 * Every collection, its validator, its indexes and its column defaults.
 *
 * This is the MongoDB counterpart of the old db/schema.sql and carries the same
 * guarantees (docs/ADR-003-mongodb.md has the full mapping). Two kinds of rule
 * live here and they are not interchangeable:
 *
 *  - Unique indexes are what make the race-prone rules safe: one active claim
 *    per business, one booking per slot, one team per student. Two concurrent
 *    writers cannot both pass an index the way they can both pass a
 *    read-then-write check in application code.
 *  - Validators are the old CHECK constraints and enums. A write that breaks
 *    one fails with code 121 (DocumentValidationFailure), whoever sends it.
 *
 * Fields keep their SQL names. Dates are BSON dates; Postgres `date` columns
 * are 'YYYY-MM-DD' strings and `time` columns are 'HH:MM' strings, both of
 * which compare correctly as strings.
 */

// Case-insensitive, like the citext columns it replaces. Set as the collection
// default, so every index and query on these collections inherits it.
export const CI = { locale: 'en', strength: 2 } as const;

export const ENUMS = {
  user_role: ['student', 'mentor', 'admin'],
  org_kind: ['school', 'business'],
  contact_kind: ['teacher', 'business_owner'],
  suppress_channel: ['email', 'phone'],
  suppress_reason: ['unsubscribed', 'hard_bounce', 'soft_bounce', 'invalid_address', 'manual'],
  claim_status: ['active', 'released', 'converted', 'expired'],
  thread_status: ['draft', 'sent', 'replied', 'interested', 'declined', 'no_response', 'bounced'],
  msg_direction: ['outbound', 'inbound'],
  delivery_state: ['queued', 'delivered', 'failed', 'bounced', 'external'],
  reply_label: ['interested', 'declined', 'question', 'auto_reply', 'out_of_office', 'bounce', 'unclear'],
  slot_status: ['open', 'booked', 'cancelled'],
} as const;

const DATE_STR = '^\\d{4}-\\d{2}-\\d{2}$';
const TIME_STR = '^([01]\\d|2[0-3]):[0-5]\\d$';

// Field type shorthands. Nullable fields may also be absent.
const str = { bsonType: 'string' };
const strN = { bsonType: ['string', 'null'] };
const bool = { bsonType: 'bool' };
const date = { bsonType: 'date' };
const dateN = { bsonType: ['date', 'null'] };
const dateStr = { bsonType: 'string', pattern: DATE_STR };
const timeStr = { bsonType: 'string', pattern: TIME_STR };
const timeStrN = { bsonType: ['string', 'null'], pattern: TIME_STR };
const obj = { bsonType: 'object' };
const en = (v: readonly string[]) => ({ enum: [...v] });

type Ix = { key: IndexSpecification; opts?: CreateIndexesOptions };

export type CollectionDef = {
  props: Record<string, Document>;
  required: string[];
  /** Extra validator clauses: the old CHECK constraints. */
  checks?: Document[];
  indexes?: Ix[];
  collation?: typeof CI;
  /** Column defaults, applied by insert() in src/lib/authz.ts. */
  defaults?: () => Document;
};

const now = () => new Date();
const hexToken = () => randomBytes(16).toString('hex');
const ix = (key: IndexSpecification, opts?: CreateIndexesOptions): Ix => ({ key, opts });
const uniq = (key: IndexSpecification, opts: CreateIndexesOptions = {}): Ix =>
  ({ key, opts: { unique: true, ...opts } });

export const COLLECTIONS = {
  seasons: {
    props: { name: str, starts_on: dateStr, ends_on: dateStr, is_active: bool, created_at: date },
    required: ['name', 'starts_on', 'ends_on', 'is_active', 'created_at'],
    // Only one season active at a time.
    indexes: [uniq({ is_active: 1 }, { name: 'seasons_one_active', partialFilterExpression: { is_active: true } })],
    defaults: () => ({ is_active: false, created_at: now() }),
  },

  profiles: {
    props: { email: str, full_name: str, role: en(ENUMS.user_role), created_at: date },
    required: ['email', 'full_name', 'role', 'created_at'],
    collation: CI,
    indexes: [uniq({ email: 1 })],
    defaults: () => ({ role: 'student', created_at: now() }),
  },

  teams: {
    props: { season_id: str, name: str, school: strN, team_email: strN, created_at: date },
    required: ['season_id', 'name', 'created_at'],
    indexes: [uniq({ season_id: 1, name: 1 })],
    defaults: () => ({ created_at: now() }),
  },

  // season_id is copied from the team on insert, never taken from input; that
  // is what the old composite FK to teams(id, season_id) guaranteed.
  team_members: {
    props: { team_id: str, profile_id: str, season_id: str, is_lead: bool },
    required: ['team_id', 'profile_id', 'season_id', 'is_lead'],
    indexes: [
      uniq({ team_id: 1, profile_id: 1 }),
      // A student is on one team per season.
      uniq({ profile_id: 1, season_id: 1 }),
    ],
    defaults: () => ({ is_lead: false }),
  },

  organizations: {
    props: {
      season_id: str, kind: en(ENUMS.org_kind), name: str, website: strN, address: strN,
      category: strN, notes: strN, added_by: strN, created_at: date,
    },
    required: ['season_id', 'kind', 'name', 'created_at'],
    collation: CI,
    // One school cannot be entered twice in different casing.
    indexes: [uniq({ season_id: 1, kind: 1, name: 1 })],
    defaults: () => ({ created_at: now() }),
  },

  // season_id and org_kind are copied from the organization on insert. org_kind
  // is denormalized so visibility ("students see business contacts only") is a
  // plain filter rather than a join on every read.
  contacts: {
    props: {
      organization_id: str, season_id: str, org_kind: en(ENUMS.org_kind),
      kind: en(ENUMS.contact_kind), full_name: strN, email: strN, phone: strN,
      role_title: strN, notes: strN, unsubscribe_token: str, added_by: strN, created_at: date,
    },
    required: ['organization_id', 'season_id', 'org_kind', 'kind', 'unsubscribe_token', 'created_at'],
    collation: CI,
    indexes: [
      // No duplicate email per season, case variants included. Partial so any
      // number of contacts can have no email.
      uniq({ season_id: 1, email: 1 }, {
        name: 'contacts_unique_email', partialFilterExpression: { email: { $type: 'string' } },
      }),
      uniq({ unsubscribe_token: 1 }),
      ix({ organization_id: 1 }),
    ],
    defaults: () => ({ unsubscribe_token: hexToken(), created_at: now() }),
  },

  suppressions: {
    props: {
      contact_id: str, channel: en(ENUMS.suppress_channel), reason: en(ENUMS.suppress_reason),
      blocks: bool, comment: strN, source: strN, created_by: strN, created_at: date,
      lifted_at: dateN, lifted_by: strN,
    },
    required: ['contact_id', 'channel', 'reason', 'blocks', 'created_at'],
    checks: [
      // unsubscribe_is_final: an opt-out is the recipient's call and can never
      // be lifted by us.
      { $nor: [{ reason: 'unsubscribed', lifted_at: { $type: 'date' } }] },
      // blocks_matches_reason: a soft bounce can never block, and an
      // unsubscribe or hard bounce always does. This is the Mautic #9190 guard.
      { $or: [
        { reason: 'soft_bounce', blocks: false },
        { reason: { $in: ['unsubscribed', 'hard_bounce'] }, blocks: true },
        { reason: { $in: ['invalid_address', 'manual'] } },
      ] },
    ],
    indexes: [ix({ contact_id: 1, channel: 1 })],
    defaults: () => ({ channel: 'email', created_at: now() }),
  },

  // Append-only. The app's database role has find/insert only on this
  // collection (scripts/mongo-init.ts), so not even an admin can edit history.
  contact_events: {
    props: { contact_id: str, kind: str, actor_id: strN, detail: obj, created_at: date },
    required: ['contact_id', 'kind', 'detail', 'created_at'],
    indexes: [ix({ contact_id: 1, created_at: -1 })],
    defaults: () => ({ detail: {}, created_at: now() }),
  },

  claims: {
    props: {
      organization_id: str, team_id: str, status: en(ENUMS.claim_status), claimed_by: strN,
      claimed_at: date, expires_at: date, released_at: dateN,
    },
    required: ['organization_id', 'team_id', 'status', 'claimed_at', 'expires_at'],
    // One team can hold a business at a time; a released one returns to the pool.
    indexes: [uniq({ organization_id: 1 }, {
      name: 'claims_one_active_per_org', partialFilterExpression: { status: 'active' },
    })],
    defaults: () => ({
      status: 'active', claimed_at: now(), expires_at: new Date(Date.now() + 14 * 86400e3),
    }),
  },

  outreach_threads: {
    props: {
      contact_id: str, team_id: strN, sender_id: str, reply_token: str,
      subject: str, status: en(ENUMS.thread_status), last_activity_at: date, created_at: date,
      // The unsent body while status is 'draft'; cleared once it is sent.
      draft_body: strN,
    },
    required: ['contact_id', 'sender_id', 'reply_token', 'subject', 'status', 'last_activity_at', 'created_at'],
    indexes: [
      uniq({ reply_token: 1 }),
      ix({ team_id: 1, last_activity_at: -1 }),
      ix({ contact_id: 1 }),
    ],
    defaults: () => ({ reply_token: hexToken(), status: 'draft', last_activity_at: now(), created_at: now() }),
  },

  messages: {
    props: {
      thread_id: str, direction: en(ENUMS.msg_direction), from_email: str, to_email: str,
      subject: strN, body_text: strN, body_html: strN, provider_message_id: strN,
      delivery: en(ENUMS.delivery_state), error: strN, sent_at: date,
    },
    required: ['thread_id', 'direction', 'from_email', 'to_email', 'delivery', 'sent_at'],
    indexes: [
      ix({ thread_id: 1, sent_at: 1 }),
      // Inbound only: a replayed reply cannot double-insert. Outbound ids may
      // repeat on purpose.
      uniq({ provider_message_id: 1 }, {
        name: 'messages_provider_id',
        partialFilterExpression: { direction: 'inbound', provider_message_id: { $type: 'string' } },
      }),
      ix({ provider_message_id: 1, direction: 1 }, { name: 'messages_by_provider_id' }),
    ],
    defaults: () => ({ delivery: 'delivered', sent_at: now() }),
  },

  // _id is the message id: one classification per message.
  classifications: {
    props: {
      label: en(ENUMS.reply_label), confidence: { bsonType: ['double', 'int', 'null'] },
      rationale: strN, model: str, created_at: date,
    },
    required: ['label', 'model', 'created_at'],
    defaults: () => ({ created_at: now() }),
  },

  send_log: {
    props: { team_id: strN, sender_id: strN, sent_at: date },
    required: ['sent_at'],
    indexes: [ix({ team_id: 1, sent_at: -1 }), ix({ sender_id: 1, sent_at: -1 })],
    defaults: () => ({ sent_at: now() }),
  },

  email_templates: {
    props: {
      season_id: str, kind: en(ENUMS.contact_kind), name: str, subject: str,
      body_text: str, created_at: date,
    },
    required: ['season_id', 'kind', 'name', 'subject', 'body_text', 'created_at'],
    indexes: [uniq({ season_id: 1, kind: 1, name: 1 })],
    defaults: () => ({ created_at: now() }),
  },

  // Raw provider payloads, including full inbound email bodies. No user policy
  // in src/lib/authz.ts reaches it; only src/lib/system.ts does.
  webhook_deliveries: {
    props: {
      provider: str, event_id: str, event_type: strN, payload: obj,
      received_at: date, handled_at: dateN, note: strN,
    },
    required: ['provider', 'event_id', 'payload', 'received_at'],
    indexes: [uniq({ provider: 1, event_id: 1 })],
    defaults: () => ({ received_at: now() }),
  },

  // One-time sign-in links. Only a SHA-256 of the token is stored, so a copy of
  // this collection cannot sign anyone in. Like webhook_deliveries, no user
  // policy reaches it; only src/lib/system.ts does. created_by is the admin who
  // made a copy-link, null when the person asked for it themselves.
  login_tokens: {
    props: {
      profile_id: str, token_hash: str, expires_at: date, used_at: dateN,
      created_by: strN, created_at: date,
    },
    required: ['profile_id', 'token_hash', 'expires_at', 'created_at'],
    indexes: [
      uniq({ token_hash: 1 }),
      ix({ profile_id: 1, created_at: -1 }),
      // MongoDB deletes rows a day after they expire. The day's grace keeps
      // them countable for the rate limit and readable when debugging.
      ix({ expires_at: 1 }, { expireAfterSeconds: 86400 }),
    ],
    defaults: () => ({ used_at: null, created_by: null, created_at: now() }),
  },

  // _id is the profile id.
  mentor_profiles: {
    props: {
      bio: strN, expertise: { bsonType: 'array', items: str }, timezone: str, meeting_link: strN,
    },
    required: ['expertise', 'timezone'],
    defaults: () => ({ expertise: [], timezone: 'America/New_York' }),
  },

  availability_rules: {
    props: {
      mentor_id: str, season_id: str, weekday: { bsonType: 'int', minimum: 0, maximum: 6 },
      start_time: timeStr, end_time: timeStr, slot_minutes: { bsonType: 'int', minimum: 1 },
    },
    required: ['mentor_id', 'season_id', 'weekday', 'start_time', 'end_time', 'slot_minutes'],
    checks: [{ $expr: { $gt: ['$end_time', '$start_time'] } }],
    indexes: [ix({ mentor_id: 1 })],
    defaults: () => ({ slot_minutes: 30 }),
  },

  availability_exceptions: {
    props: { mentor_id: str, on_date: dateStr, is_blocked: bool, start_time: timeStrN, end_time: timeStrN },
    required: ['mentor_id', 'on_date', 'is_blocked'],
    indexes: [ix({ mentor_id: 1, on_date: 1 })],
    defaults: () => ({ is_blocked: true }),
  },

  slots: {
    props: {
      mentor_id: str, season_id: str, starts_at: date, ends_at: date,
      status: en(ENUMS.slot_status), meeting_link: strN, created_at: date,
    },
    required: ['mentor_id', 'season_id', 'starts_at', 'ends_at', 'status', 'created_at'],
    indexes: [
      uniq({ mentor_id: 1, starts_at: 1 }),
      ix({ season_id: 1, starts_at: 1 }, { name: 'slots_open', partialFilterExpression: { status: 'open' } }),
    ],
    defaults: () => ({ status: 'open', created_at: now() }),
  },

  bookings: {
    props: { slot_id: str, team_id: str, booked_by: str, topic: strN, cancelled_at: dateN, created_at: date },
    required: ['slot_id', 'team_id', 'booked_by', 'created_at'],
    // A slot cannot be double-booked.
    indexes: [uniq({ slot_id: 1 }), ix({ team_id: 1 })],
    defaults: () => ({ created_at: now() }),
  },

  notifications: {
    props: { booking_id: str, kind: str, sent_at: date },
    required: ['booking_id', 'kind', 'sent_at'],
    // A confirmation or reminder sends once.
    indexes: [uniq({ booking_id: 1, kind: 1 })],
    defaults: () => ({ sent_at: now() }),
  },
} satisfies Record<string, CollectionDef>;

export type CollectionName = keyof typeof COLLECTIONS;
export const COLLECTION_NAMES = Object.keys(COLLECTIONS) as CollectionName[];

/** The full validator for one collection, as passed to createCollection/collMod. */
export function validatorFor(name: CollectionName): Document {
  const def: CollectionDef = COLLECTIONS[name];
  const schema = {
    $jsonSchema: {
      bsonType: 'object',
      required: ['_id', ...def.required],
      // Rejects misspelled fields instead of silently storing them.
      additionalProperties: false,
      properties: { _id: str, ...def.props },
    },
  };
  return def.checks?.length ? { $and: [schema, ...def.checks] } : schema;
}

/** A new document with its column defaults applied, as an INSERT would. */
export function withDefaults(name: CollectionName, doc: Document): Row {
  const def: CollectionDef = COLLECTIONS[name];
  return { _id: randomUUID(), ...def.defaults?.(), ...doc } as Row;
}

export const DUPLICATE_KEY = 11000;          // was Postgres 23505
export const VALIDATION_FAILED = 121;        // was Postgres 23514

export const isDuplicate = (e: unknown) => (e as { code?: number })?.code === DUPLICATE_KEY;
export const isValidationError = (e: unknown) => (e as { code?: number })?.code === VALIDATION_FAILED;

/** A stored document. Every collection uses string (UUID) ids. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = { _id: string; [field: string]: any };
