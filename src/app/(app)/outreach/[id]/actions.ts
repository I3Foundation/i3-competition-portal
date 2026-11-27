'use server';
import { redirect } from 'next/navigation';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { requireUser } from '@/lib/session';
import { flash } from '@/lib/flash';
import { sendOutreach } from '@/lib/outreach';

export async function setStatus(formData: FormData) {
  const u = await requireUser();
  const threadId = String(formData.get('thread_id'));
  await withUser(u.id, (c) =>
    table(c, 'outreach_threads').update({ _id: threadId },
      { $set: { status: String(formData.get('status')), last_activity_at: new Date() } }));
  redirect(`/outreach/${threadId}`);
}

export async function logReplyManually(formData: FormData) {
  const u = await requireUser();
  const threadId = String(formData.get('thread_id'));
  const body = String(formData.get('body') ?? '').trim();
  if (!body) redirect(`/outreach/${threadId}`);
  await withUser(u.id, async (c) => {
    const threads = table(c, 'outreach_threads');
    const thread = await threads.findOne({ _id: threadId });
    const ct = thread ? await table(c, 'contacts').findOne({ _id: thread.contact_id }) : null;
    await table(c, 'messages').insert({
      thread_id: threadId, direction: 'inbound', from_email: ct?.email ?? 'unknown',
      to_email: u.email, body_text: body,
    });
    await threads.update({ _id: threadId, status: { $in: ['draft', 'sent', 'no_response'] } },
      { $set: { status: 'replied', last_activity_at: new Date() } });
    if (thread) {
      await table(c, 'contact_events').insert({
        contact_id: thread.contact_id, kind: 'replied', actor_id: u.id, detail: { logged_by_hand: true },
      });
    }
  });
  flash(`/outreach/${threadId}`, 'msg', 'Reply recorded.');
}

export async function followUp(formData: FormData) {
  const u = await requireUser();
  const threadId = String(formData.get('thread_id'));
  const result = await sendOutreach({
    actorId: u.id, actorName: u.full_name, actorEmail: u.email,
    contactId: String(formData.get('contact_id')),
    teamId: u.role === 'admin' ? null : u.team_id,
    subject: String(formData.get('subject') ?? '').trim(),
    body: String(formData.get('body') ?? '').trim(),
    threadId,   // same thread, so replies keep landing in one place
  });
  if (!result.ok) flash(`/outreach/${threadId}`, 'err', result.reason);
  flash(`/outreach/${threadId}`, 'msg', result.transport === 'dev'
    ? 'Follow-up recorded (dev transport — nothing emailed).'
    : 'Follow-up sent.');
}
