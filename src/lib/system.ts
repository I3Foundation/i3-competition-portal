import { createHash, randomBytes } from 'node:crypto';
import type { Document } from 'mongodb';
import type { Ctx } from './db';
import { insertBypassingPolicy } from './authz';
import { type Row, withDefaults } from './schema';
import { addDays, dateIn, weekdayOf, zonedToUtc } from './tz';

/**
 * The old `app.*` security definer functions from db/functions.sql.
 *
 * These deliberately bypass src/lib/authz.ts, exactly as security definer
 * bypassed RLS: each one does one narrow thing that a caller's own policies
 * would not allow (an anonymous recipient opting out, a webhook with no
 * session recording a bounce). Keep them narrow. Anything broader belongs in a
 * page, going through table().
 */

type Channel = 'email' | 'phone';
const s = (c: Ctx) => ({ session: c.session });

export async function activeSeasonId(c: Ctx): Promise<string | null> {
  const season = await c.db.collection<{ _id: string }>('seasons').findOne({ is_active: true }, s(c));
  return season?._id ?? null;
}

/**
 * The single source of truth for "may we contact this person on this channel?"
 * Soft bounces are recorded but never block (blocks=false is enforced by the
 * validator), which is the Mautic #9190 behaviour we are not reproducing.
 */
export async function isSuppressed(c: Ctx, contactId: string, channel: Channel = 'email') {
  return (await suppressedIds(c, [contactId], channel)).has(contactId);
}

/** isSuppressed for many contacts at once: the subset that may not be contacted. */
export async function suppressedIds(c: Ctx, contactIds: string[], channel: Channel = 'email') {
  const rows = await c.db.collection<Row>('suppressions').find(
    { contact_id: { $in: contactIds }, channel, blocks: true, lifted_at: null },
    { ...s(c), projection: { contact_id: 1 } }).toArray();
  return new Set(rows.map((r) => r.contact_id as string));
}

/**
 * Records a recipient's own opt-out. Runs with no session: the token is the
 * authorization. Idempotent, and false for an unknown token so the caller can
 * render a neutral page rather than confirming whether the token existed.
 */
export async function unsubscribeByToken(c: Ctx, token: string, comment: string | null = null) {
  if (!token || token.length < 8) return false;
  const contact = await c.db.collection<Row>('contacts').findOne({ unsubscribe_token: token }, s(c));
  if (!contact) return false;

  const already = await c.db.collection<Row>('suppressions').countDocuments(
    { contact_id: contact._id, channel: 'email', reason: 'unsubscribed' }, { ...s(c), limit: 1 });
  if (already) return true;

  await insertBypassingPolicy(c, 'suppressions', {
    contact_id: contact._id, channel: 'email', reason: 'unsubscribed', blocks: true,
    comment, source: 'recipient',
  });
  // actor_id stays null: this was the recipient, not a member of staff.
  await insertBypassingPolicy(c, 'contact_events', {
    contact_id: contact._id, kind: 'suppressed', actor_id: null,
    detail: { reason: 'unsubscribed', source: 'recipient' },
  });
  return true;
}

/**
 * Records a provider delivery before anything acts on it. Returns the new id,
 * or null if this event was already recorded -- providers retry routinely, so
 * every handler must treat null as "already done, acknowledge and stop".
 *
 * An upsert rather than insert-and-catch: a duplicate-key error would abort
 * the surrounding transaction.
 */
export async function recordWebhook(
  c: Ctx, provider: string, eventId: string, eventType: string | null, payload: Document,
): Promise<string | null> {
  const row = withDefaults('webhook_deliveries', { event_type: eventType, payload });
  const res = await c.db.collection<Row>('webhook_deliveries').updateOne(
    { provider, event_id: eventId },
    { $setOnInsert: row },
    { ...s(c), upsert: true });
  return res.upsertedId ? String(res.upsertedId) : null;
}

export async function markWebhookHandled(c: Ctx, id: string, note: string | null = null) {
  await c.db.collection<Row>('webhook_deliveries').updateOne(
    { _id: id }, { $set: { handled_at: new Date(), note } }, s(c));
}

/**
 * Sends a team (or, for organiser recruiting, one sender) has made in the last
 * 24h. The cap protects the sending domain's reputation.
 */
export async function sendsLastDay(c: Ctx, teamId: string | null, senderId: string) {
  return c.db.collection<Row>('send_log').countDocuments({
    sent_at: { $gt: new Date(Date.now() - 86400e3) },
    ...(teamId ? { team_id: teamId } : { sender_id: senderId }),
  }, s(c));
}

/** Resolves a reply token to the thread's sender, so a webhook can act as them. */
export async function threadSenderByToken(c: Ctx, token: string): Promise<string | null> {
  const t = await c.db.collection<Row>('outreach_threads').findOne(
    { reply_token: token }, { ...s(c), projection: { sender_id: 1 } });
  return (t?.sender_id as string) ?? null;
}

/**
 * Applies a provider delivery event to the right contact. The provider message
 * id is authoritative; the recipient address is a fallback. Returns the contact
 * id acted on, or null if nothing matched -- a bounce for a contact we deleted
 * should be recorded and dropped, not retried forever.
 */
export async function applyDeliveryEvent(c: Ctx, opts: {
  providerId: string | null; to: string | null;
  reason: string; blocks: boolean; note: string | null;
}): Promise<string | null> {
  let contactId: string | null = null;
  let messageId: string | null = null;

  if (opts.providerId) {
    const m = await c.db.collection<Row>('messages').findOne({ provider_message_id: opts.providerId }, s(c));
    if (m) {
      const t = await c.db.collection<Row>('outreach_threads').findOne({ _id: m.thread_id }, s(c));
      if (t) { messageId = m._id as unknown as string; contactId = t.contact_id as string; }
    }
  }
  if (!contactId && opts.to) {
    // contacts has a case-insensitive default collation, like the citext column.
    const ct = await c.db.collection<Row>('contacts').findOne({ email: opts.to }, s(c));
    contactId = (ct?._id as unknown as string) ?? null;
  }
  if (!contactId) return null;

  if (messageId && opts.blocks) {
    await c.db.collection<Row>('messages').updateOne(
      { _id: messageId },
      { $set: { delivery: 'bounced', error: opts.note } }, s(c));
  }

  // Repeat soft bounces accumulate on purpose; a blocking row is inserted once.
  if (opts.blocks) {
    const dup = await c.db.collection<Row>('suppressions').countDocuments(
      { contact_id: contactId, channel: 'email', reason: opts.reason, lifted_at: null },
      { ...s(c), limit: 1 });
    if (dup) return contactId;
  }

  await insertBypassingPolicy(c, 'suppressions', {
    contact_id: contactId, channel: 'email', reason: opts.reason, blocks: opts.blocks,
    comment: opts.note, source: 'webhook',
  });
  await insertBypassingPolicy(c, 'contact_events', {
    contact_id: contactId, kind: 'suppressed', actor_id: null,
    detail: { reason: opts.reason, blocks: opts.blocks, source: 'webhook', note: opts.note },
  });
  return contactId;
}

/**
 * Materializes concrete slots from a mentor's weekly rules for the next
 * `weeks` weeks. Idempotent: existing slots are left alone, and a date the
 * mentor blocked off is never resurrected. Returns how many were created.
 */
export async function generateSlots(c: Ctx, mentorId: string, weeks = 4): Promise<number> {
  if (mentorId !== c.user?.id && c.user?.role !== 'admin') {
    throw new Error('can only generate your own slots');
  }
  const mp = await c.db.collection<Row>('mentor_profiles').findOne({ _id: mentorId }, s(c));
  if (!mp) return 0;
  const tz = mp.timezone as string;
  const rules = await c.db.collection<Row>('availability_rules').find({ mentor_id: mentorId }, s(c)).toArray();
  const blocked = new Set((await c.db.collection<Row>('availability_exceptions')
    .find({ mentor_id: mentorId, is_blocked: true }, s(c)).toArray()).map((e) => e.on_date as string));

  const today = new Date().toISOString().slice(0, 10);
  let inserted = 0;
  for (let i = 0; i < weeks * 7; i++) {
    const day = addDays(today, i);
    for (const r of rules) {
      if (weekdayOf(day) !== r.weekday) continue;
      const step = (r.slot_minutes as number) * 60e3;
      const last = zonedToUtc(day, r.end_time, tz).getTime() - step;
      for (let t = zonedToUtc(day, r.start_time, tz).getTime(); t <= last; t += step) {
        const starts = new Date(t);
        if (blocked.has(dateIn(starts, tz))) continue;
        const { mentor_id: _m, starts_at: _s, ...rest } = withDefaults('slots', {
          mentor_id: mentorId, season_id: r.season_id, starts_at: starts,
          ends_at: new Date(t + step), meeting_link: mp.meeting_link ?? null,
        });
        const res = await c.db.collection<Row>('slots').updateOne(
          { mentor_id: mentorId, starts_at: starts }, { $setOnInsert: rest }, { ...s(c), upsert: true });
        if (res.upsertedCount) inserted++;
      }
    }
  }
  return inserted;
}

// ------------------------------------------------------------------ sign-in

/** A link the person asked for themselves. Short, because it sits in an inbox. */
export const LOGIN_LINK_MINUTES = 15;
/** A link an admin copied to hand over directly (text, chat), so it may be opened later. */
export const ADMIN_LINK_HOURS = 24;
/** Links per person per LOGIN_LINK_MINUTES. Stops anyone flooding an inbox. */
export const LOGIN_RATE_LIMIT = 5;

export const hashLoginToken = (token: string) => createHash('sha256').update(token).digest('hex');

export type IssuedLogin = { token: string; profileId: string; email: string; fullName: string };

/**
 * Issues a one-time sign-in token. Returns the raw token, which exists only in
 * the email or the admin's copy-link; the database keeps its hash.
 *
 * By email (self-service): runs with no session. Returns null for an unknown
 * address, and the caller must respond identically either way so the login
 * form never reveals who has an account. profiles is case-insensitive, so
 * "Jordan@X.edu" finds "jordan@x.edu".
 *
 * By profile id (admin copy-link): the caller must be an admin.
 *
 * Both return null once LOGIN_RATE_LIMIT is reached.
 */
export async function issueLoginToken(
  c: Ctx, by: { email: string } | { profileId: string },
): Promise<IssuedLogin | null> {
  const byAdmin = 'profileId' in by;
  if (byAdmin && c.user?.role !== 'admin') throw new Error('only an admin can create a sign-in link for someone');

  const profile = await c.db.collection<Row>('profiles').findOne(
    byAdmin ? { _id: by.profileId } : { email: by.email.trim() }, s(c));
  if (!profile) return null;

  const tokens = c.db.collection<Row>('login_tokens');
  const recent = await tokens.countDocuments({
    profile_id: profile._id, created_at: { $gt: new Date(Date.now() - LOGIN_LINK_MINUTES * 60e3) },
  }, s(c));
  if (recent >= LOGIN_RATE_LIMIT) return null;

  const token = randomBytes(32).toString('base64url');
  const lifetime = byAdmin ? ADMIN_LINK_HOURS * 3600e3 : LOGIN_LINK_MINUTES * 60e3;
  await insertBypassingPolicy(c, 'login_tokens', {
    profile_id: profile._id, token_hash: hashLoginToken(token),
    expires_at: new Date(Date.now() + lifetime), created_by: byAdmin ? c.user!.id : null,
  });
  return { token, profileId: profile._id, email: profile.email, fullName: profile.full_name };
}

/**
 * Spends a sign-in token and returns whose it was, or null if it is unknown,
 * expired or already used. One atomic update, so a link clicked twice at once
 * signs in once.
 */
export async function consumeLoginToken(c: Ctx, token: string): Promise<string | null> {
  if (!token || token.length < 20) return null;
  const row = await c.db.collection<Row>('login_tokens').findOneAndUpdate(
    { token_hash: hashLoginToken(token), used_at: null, expires_at: { $gt: new Date() } },
    { $set: { used_at: new Date() } },
    s(c));
  return (row?.profile_id as string) ?? null;
}

// ------------------------------------------------------------ booking mail

/** Everything a booking email needs: who, when, and where to meet. */
export type BookingMail = {
  mentorName: string; mentorEmail: string; teamName: string; topic: string | null;
  startsAt: Date; timezone: string; meetingLink: string | null; teamEmails: string[];
};

/**
 * The people on both sides of a booking. Bypasses policy because a student
 * booking a mentor may not read the mentor's profile row in full, and the
 * reminder job runs with no user at all.
 */
export async function bookingMail(c: Ctx, bookingId: string): Promise<BookingMail | null> {
  const db = c.db;
  const b = await db.collection('bookings').findOne({ _id: bookingId as never }, s(c));
  if (!b) return null;
  const slot = await db.collection('slots').findOne({ _id: b.slot_id }, s(c));
  if (!slot) return null;
  const [mentor, mp, team, members] = await Promise.all([
    db.collection('profiles').findOne({ _id: slot.mentor_id }, s(c)),
    db.collection('mentor_profiles').findOne({ _id: slot.mentor_id }, s(c)),
    db.collection('teams').findOne({ _id: b.team_id }, s(c)),
    db.collection('team_members').find({ team_id: b.team_id }, s(c)).toArray(),
  ]);
  if (!mentor || !team) return null;
  const people = await db.collection('profiles')
    .find({ _id: { $in: members.map((m) => m.profile_id) } }, s(c)).toArray();
  const teamEmails = [...new Set([...people.map((p) => p.email as string), team.team_email].filter(Boolean))];
  return {
    mentorName: mentor.full_name, mentorEmail: mentor.email, teamName: team.name, topic: b.topic ?? null,
    startsAt: slot.starts_at, timezone: mp?.timezone ?? 'America/New_York',
    meetingLink: slot.meeting_link ?? mp?.meeting_link ?? null, teamEmails,
  };
}

/**
 * Records that `kind` was sent for a booking. The unique (booking_id, kind)
 * index throws a duplicate-key error if it already was, which makes each email
 * go out at most once even when two reminder runs overlap. The caller catches
 * that OUTSIDE the transaction: swallowing it inside would leave an aborted
 * transaction that the driver retries as "transient" for two minutes.
 */
export async function claimNotification(c: Ctx, bookingId: string, kind: string): Promise<void> {
  await insertBypassingPolicy(c, 'notifications', { booking_id: bookingId, kind });
}

/** Live bookings whose session starts between `from` and `to`. */
export async function bookingsStartingBetween(c: Ctx, from: Date, to: Date): Promise<string[]> {
  const slots = await c.db.collection('slots')
    .find({ starts_at: { $gte: from, $lt: to }, status: 'booked' }, { ...s(c), projection: { _id: 1 } }).toArray();
  const bookings = await c.db.collection('bookings')
    .find({ slot_id: { $in: slots.map((x) => x._id) }, cancelled_at: null }, { ...s(c), projection: { _id: 1 } })
    .toArray();
  return bookings.map((b) => String(b._id));
}
