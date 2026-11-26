import { NextResponse } from 'next/server';
import type { Document } from 'mongodb';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { markWebhookHandled, recordWebhook, threadSenderByToken } from '@/lib/system';
import { innerJoin } from '@/lib/queries';
import { verifyInbound, threadTokenFrom } from '@/lib/webhook';
import { sendMail, unsubscribeUrlFor, replyToFor } from '@/lib/mail';

/**
 * Inbound replies.
 *
 * A reply arrives at r+<thread_token>@mail.<domain>, which is how a reply is
 * attached to the right thread without the recipient doing anything. Routing on
 * the token rather than on the From address matters: people reply from a
 * different address than the one we wrote to more often than you would think.
 */
export async function POST(req: Request) {
  const raw = await req.text();

  const auth = verifyInbound(raw, req.headers);
  if (!auth.ok) {
    // 401, not 400: the relay should retry after the secret is fixed.
    return NextResponse.json({ error: auth.why }, { status: 401 });
  }

  let body: {
    to?: string; envelopeTo?: string; from?: string; subject?: string;
    text?: string; html?: string; messageId?: string;
  };
  try { body = JSON.parse(raw); } catch { return NextResponse.json({ error: 'bad json' }, { status: 400 }); }

  const eventId = body.messageId ?? `inbound-${Date.now()}`;

  // Record before acting.
  const deliveryId = await withUser(null, (c) => recordWebhook(c, 'inbound', eventId, 'reply', body));

  // A NULL id means we have seen this delivery already.
  if (deliveryId === null) {
    return NextResponse.json({ ok: true, duplicate: true });
  }

  const token = threadTokenFrom(body.to, body.envelopeTo);
  if (!token) {
    await withUser(null, (c) => markWebhookHandled(c, deliveryId, 'no thread token in recipient address'));
    // 200: retrying will not make a token appear. Stored for inspection.
    return NextResponse.json({ ok: true, routed: false, reason: 'no thread token' });
  }

  // The handler has no session, so the outreach_threads policy hides every
  // thread. Resolve the thread's owner through threadSenderByToken(), then do
  // the actual work as that owner -- who is by definition allowed to see their
  // own thread. This keeps the webhook from needing broad access.
  const senderId = await withUser(null, (c) => threadSenderByToken(c, token));

  if (!senderId) {
    await withUser(null, (c) => markWebhookHandled(c, deliveryId, `unknown thread token ${token}`));
    return NextResponse.json({ ok: true, routed: false, reason: 'unknown token' });
  }

  return await attach(senderId, token, body, eventId, deliveryId);
}

async function attach(
  senderId: string,
  token: string,
  body: { from?: string; subject?: string; text?: string; html?: string },
  eventId: string,
  deliveryId: string,
) {
  const result = await withUser(senderId, async (c) => {
    const [t] = await table(c, 'outreach_threads').aggregate<Document>([
      { $match: { reply_token: token } },
      ...innerJoin('profiles', 'sender_id', 'p'),
      ...innerJoin('contacts', 'contact_id', 'ct'),
    ]);
    if (!t) return null;

    // provider_message_id is uniquely indexed for inbound mail, so a replay
    // cannot double-insert even if it slipped past the webhook_deliveries
    // check. Checked first because a duplicate-key error would abort the
    // transaction.
    const messages = table(c, 'messages');
    if (!await messages.findOne({ provider_message_id: eventId, direction: 'inbound' })) {
      await messages.insert({
        thread_id: t._id, direction: 'inbound', from_email: body.from ?? 'unknown',
        to_email: `r+${token}`, subject: body.subject ?? t.subject,
        body_text: body.text ?? null, body_html: body.html ?? null, provider_message_id: eventId,
      });
    }

    // Only advance a thread that is still waiting. An organiser who already
    // classified this as interested/declined should not be overwritten by a
    // later "thanks!" landing in the same thread.
    await table(c, 'outreach_threads').update(
      { _id: t._id, status: { $in: ['draft', 'sent', 'no_response'] } },
      { $set: { status: 'replied', last_activity_at: new Date() } });

    await table(c, 'contact_events').insert({
      contact_id: t.contact_id, kind: 'replied', actor_id: null,
      detail: { thread_id: t._id, from: body.from ?? null },
    });

    return {
      id: t._id as string, subject: t.subject as string, sender_email: t.p.email as string,
      unsubscribe_token: t.ct.unsubscribe_token as string, reply_token: t.reply_token as string,
    };
  });

  if (!result) {
    await withUser(null, (c) => markWebhookHandled(c, deliveryId, 'thread vanished'));
    return NextResponse.json({ ok: true, routed: false });
  }

  // Forward a copy so the student is not cut out of their own conversation.
  if (result.sender_email) {
    await sendMail({
      to: result.sender_email,
      subject: `Reply: ${result.subject}`,
      text: `${body.from ?? 'They'} replied to your outreach:\n\n`
          + `${(body.text ?? '(no text)').slice(0, 4000)}\n\n`
          + `View the thread: ${(process.env.APP_URL ?? 'http://localhost:3100')}/outreach/${result.id}`,
      fromName: 'I³ Portal',
      replyTo: replyToFor(result.reply_token),
      unsubscribeUrl: unsubscribeUrlFor(result.unsubscribe_token),
    });
  }

  await withUser(null, (c) => markWebhookHandled(c, deliveryId, 'reply attached'));

  return NextResponse.json({ ok: true, routed: true, threadId: result.id });
}
