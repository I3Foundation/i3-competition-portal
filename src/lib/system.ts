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
