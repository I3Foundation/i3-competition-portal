'use server';
import { requireUser } from '@/lib/session';
import { flash } from '@/lib/flash';
import { sendOutreach, recordExternalSend } from '@/lib/outreach';

export async function send(formData: FormData) {
  const u = await requireUser();
  const contactId = String(formData.get('contact_id'));
  const result = await sendOutreach({
    actorId: u.id, actorName: u.full_name, actorEmail: u.email,
    contactId,
    teamId: u.role === 'admin' ? null : u.team_id,
    subject: String(formData.get('subject') ?? '').trim(),
    body: String(formData.get('body') ?? '').trim(),
  });
  if (!result.ok) flash(`/outreach/new?contact=${contactId}`, 'err', result.reason);
  flash(`/outreach/${result.threadId}`, 'msg', result.transport === 'dev'
    ? 'Recorded. RESEND_API_KEY is not set, so nothing was actually emailed.'
    : 'Sent.');
}

export async function markSentExternally(formData: FormData) {
  const u = await requireUser();
  const contactId = String(formData.get('contact_id'));
  const result = await recordExternalSend({
    actorId: u.id, contactId,
    teamId: u.role === 'admin' ? null : u.team_id,
    subject: String(formData.get('subject') ?? '').trim(),
    body: String(formData.get('body') ?? '').trim(),
  });
  if (!result.ok) flash(`/outreach/new?contact=${contactId}`, 'err', result.reason);
  flash(`/outreach/${result.threadId}`, 'msg', 'Recorded as sent from your own email. Replies will go '
    + 'to your inbox, not the portal — log them on the thread.');
}
