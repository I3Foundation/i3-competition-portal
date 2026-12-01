import 'server-only';
import { withUser } from './db';
import { table } from './authz';
import { isSuppressed, sendsLastDay } from './system';
import { sendMail, replyToFor, unsubscribeUrlFor, transportName } from './mail';

export const SEND_CAP_PER_DAY = Number(process.env.SEND_CAP_PER_DAY ?? 40);

export type SendOutcome =
  | { ok: true; threadId: string; transport: 'resend' | 'dev' }
  | { ok: false; reason: string };

// Explicit discriminant: without it TS widens the union returned from the
// transaction and `reserved.err` reads as possibly-undefined.
type Reserved =
  | { kind: 'error'; err: string }
  | { kind: 'ok'; threadId: string; messageId: string; to: string;
      token: string; replyToken: string; wasDraft: boolean };

/**
 * Sends one outreach email and records it.
 *
 * Three guarantees, in this order:
 *
 *  1. Nothing is sent to a suppressed contact. isSuppressed() is the only
 *     authority; this function never second-guesses it with its own filter.
 *  2. A team (or an organiser, for recruiting) cannot exceed SEND_CAP_PER_DAY.
 *     Cold email from a young domain is the fastest way to ruin its reputation.
 *  3. The message row is written as 'queued' BEFORE the network call and
 *     updated after. If the process dies mid-send, a row left 'queued' records
 *     that a send may have gone out -- the alternative is an invisible send.
 */
export async function sendOutreach(opts: {
  actorId: string;
  actorName: string;
  actorEmail: string;
  contactId: string;
  teamId: string | null;
  subject: string;
  body: string;
  threadId?: string;
}): Promise<SendOutcome> {
  const { actorId, contactId, teamId } = opts;

  // --- phase 1: check, then reserve -------------------------------------
  const reserved: Reserved = await withUser(actorId, async (c): Promise<Reserved> => {
    const ct = await table(c, 'contacts').findOne({ _id: contactId });
    if (!ct) return { kind: 'error', err: 'That contact is not visible to you.' };
    if (!ct.email) return { kind: 'error', err: 'That contact has no email address on file.' };

    // Guarantee 1.
    if (await isSuppressed(c, ct._id)) {
      return { kind: 'error',
               err: 'That contact is suppressed — unsubscribed, or the address is known bad.' };
    }

    // Guarantee 2.
    if (await sendsLastDay(c, teamId, actorId) >= SEND_CAP_PER_DAY) {
      return { kind: 'error',
               err: `Daily send limit reached (${SEND_CAP_PER_DAY}). This protects `
                  + `the sending domain's reputation — try again tomorrow.` };
    }

    // Reuse the thread on a follow-up so replies keep landing in one place.
    const threads = table(c, 'outreach_threads');
    const thread = opts.threadId
      ? await threads.findOne({ _id: opts.threadId })
      : await threads.insert({
          contact_id: contactId, team_id: teamId, sender_id: actorId,
          subject: opts.subject, status: 'draft',
        });
    if (!thread || thread.contact_id !== contactId) return { kind: 'error', err: 'Could not open that thread.' };

    // Guarantee 3.
    const m = await table(c, 'messages').insert({
      thread_id: thread._id, direction: 'outbound',
      from_email: `outreach@${process.env.MAIL_FROM_DOMAIN ?? 'mail.i3competition.com'}`,
      to_email: ct.email, subject: opts.subject, body_text: opts.body, delivery: 'queued',
    });

    return {
      kind: 'ok', threadId: thread._id, messageId: m._id, to: ct.email,
      token: ct.unsubscribe_token, replyToken: thread.reply_token,
      wasDraft: Boolean(opts.threadId) && thread.status === 'draft',
    };
  });

  if (reserved.kind === 'error') return { ok: false, reason: reserved.err };

  // --- phase 2: the actual send (outside any transaction) ----------------
  const result = await sendMail({
    to: reserved.to,
    subject: opts.subject,
    text: opts.body,
    fromName: `${opts.actorName} (I³ Competition)`,
    replyTo: replyToFor(reserved.replyToken),
    unsubscribeUrl: unsubscribeUrlFor(reserved.token),
  });

  // --- phase 3: record the outcome ---------------------------------------
  //
  // By this point the mail has either gone out or it has not, and that fact
  // cannot be undone. So a failure to RECORD it must never throw: the mail is
  // already sent, and leaving the row 'queued' while showing the user an error
  // is the one outcome worse than a missing provider id.
  try {
  await withUser(actorId, async (c) => {
    const messages = table(c, 'messages');
    if (result.ok) {
      await messages.update({ _id: reserved.messageId },
        { $set: { delivery: 'delivered', provider_message_id: result.providerMessageId, error: null } });
      // A sent draft keeps its edited subject and drops the saved body.
      await table(c, 'outreach_threads').update({ _id: reserved.threadId },
        { $set: { status: 'sent', last_activity_at: new Date(), draft_body: null,
                  ...(reserved.wasDraft ? { subject: opts.subject } : {}) } });
      await table(c, 'send_log').insert({ team_id: teamId, sender_id: actorId });
      await table(c, 'contact_events').insert({
        contact_id: contactId, kind: 'contacted', actor_id: actorId,
        detail: { thread_id: reserved.threadId, transport: result.transport },
      });
    } else {
      // Not counted against the cap: nothing left the building.
      await messages.update({ _id: reserved.messageId },
        { $set: { delivery: 'failed', error: result.error } });
      await table(c, 'contact_events').insert({
        contact_id: contactId, kind: 'send_failed', actor_id: actorId,
        detail: { error: result.error },
      });
    }
  });
  } catch (e) {
    console.error('[outreach] send succeeded but recording failed', e);
    // Second chance without the provider id, which is the only field that can
    // realistically collide. A row left 'queued' means even this failed, and is
    // the signal to go looking.
    if (result.ok) {
      await withUser(actorId, (c) =>
        table(c, 'messages').update({ _id: reserved.messageId }, { $set: {
          delivery: 'delivered', error: `recorded without provider id: ${String(e).slice(0, 200)}`,
        } })).catch(() => {});
    }
  }

  return result.ok
    ? { ok: true, threadId: reserved.threadId, transport: result.transport }
    : { ok: false, reason: `Send failed: ${result.error}` };
}

export { transportName };

/**
 * Records a send the student made from their own mail client via a compose
 * link. The portal never saw the message leave, so this is the student
 * asserting they sent it.
 *
 * Still gated on suppression. An opt-out means nobody emails that person --
 * including from a personal account. Enforcing it only on the portal's own
 * sends would make the unsubscribe button decorative, and would be the kind of
 * gap that gets a sending domain and a nonprofit's name in a spam report.
 *
 * Deliberately does NOT write to send_log: the daily cap protects our sending
 * domain's reputation, and these do not touch it. Gmail's own limits apply.
 */
export async function recordExternalSend(opts: {
  actorId: string;
  contactId: string;
  teamId: string | null;
  subject: string;
  body: string;
  threadId?: string;
}): Promise<SendOutcome> {
  type Recorded = { kind: 'error'; err: string } | { kind: 'ok'; threadId: string };

  const result: Recorded = await withUser(opts.actorId, async (c): Promise<Recorded> => {
    const ct = await table(c, 'contacts').findOne({ _id: opts.contactId });
    if (!ct) return { kind: 'error', err: 'That contact is not visible to you.' };
    if (!ct.email) {
      return { kind: 'error', err: 'That contact has no email address on file.' };
    }
    if (await isSuppressed(c, ct._id)) {
      return { kind: 'error',
               err: 'That contact is suppressed — unsubscribed, or the address is '
                  + 'known bad. Do not email them from your own account either.' };
    }

    const threads = table(c, 'outreach_threads');
    const threadId = opts.threadId
      ?? (await threads.insert({
        contact_id: opts.contactId, team_id: opts.teamId, sender_id: opts.actorId,
        subject: opts.subject, status: 'draft',
      }))._id;

    const me = await table(c, 'profiles').findOne({ _id: opts.actorId });
    await table(c, 'messages').insert({
      thread_id: threadId, direction: 'outbound', from_email: me?.email,
      to_email: ct.email, subject: opts.subject, body_text: opts.body, delivery: 'external',
    });

    await threads.update({ _id: threadId }, { $set: { status: 'sent', last_activity_at: new Date() } });

    await table(c, 'contact_events').insert({
      contact_id: opts.contactId, kind: 'contacted', actor_id: opts.actorId,
      detail: { thread_id: threadId, via: 'external', replies_captured: false },
    });

    return { kind: 'ok', threadId };
  });

  return result.kind === 'error'
    ? { ok: false, reason: result.err }
    : { ok: true, threadId: result.threadId, transport: 'dev' };
}
