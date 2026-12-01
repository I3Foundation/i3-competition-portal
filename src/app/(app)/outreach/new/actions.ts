'use server';
import { requireUser } from '@/lib/session';
import { flash } from '@/lib/flash';
import { sendOutreach, recordExternalSend } from '@/lib/outreach';
import { discardDraft, saveDraft } from '@/lib/drafts';

/** Where to come back to on an error: the draft if there is one, else the contact. */
const backTo = (draftId: string | null, contactId: string) =>
  draftId ? `/outreach/new?draft=${draftId}` : `/outreach/new?contact=${contactId}`;

export async function send(formData: FormData) {
  const u = await requireUser();
  const contactId = String(formData.get('contact_id'));
  const draftId = String(formData.get('draft_id') ?? '') || null;
  const result = await sendOutreach({
    actorId: u.id, actorName: u.full_name, actorEmail: u.email,
    contactId,
    teamId: u.role === 'admin' ? null : u.team_id,
    subject: String(formData.get('subject') ?? '').trim(),
    body: String(formData.get('body') ?? '').trim(),
    // Sending a draft reuses its thread, so it stops being a draft.
    threadId: draftId ?? undefined,
  });
  if (!result.ok) flash(backTo(draftId, contactId), 'err', result.reason);
  flash(`/outreach/${result.threadId}`, 'msg', result.transport === 'dev'
    ? 'Recorded. RESEND_API_KEY is not set, so nothing was actually emailed.'
    : 'Sent.');
}

export async function saveDraftAction(formData: FormData) {
  const u = await requireUser();
  const contactId = String(formData.get('contact_id'));
  const draftId = String(formData.get('draft_id') ?? '') || null;
  const r = await saveDraft({
    actorId: u.id, teamId: u.role === 'admin' ? null : u.team_id, contactId, draftId,
    subject: String(formData.get('subject') ?? ''), body: String(formData.get('body') ?? ''),
  });
  if (!r.ok) flash(backTo(draftId, contactId), 'err', r.reason);
  flash(`/outreach/new?draft=${r.id}`, 'msg', 'Draft saved.');
}

export async function markSentExternally(formData: FormData) {
  const u = await requireUser();
  const contactId = String(formData.get('contact_id'));
  const draftId = String(formData.get('draft_id') ?? '') || null;
  const result = await recordExternalSend({
    actorId: u.id, contactId,
    teamId: u.role === 'admin' ? null : u.team_id,
    subject: String(formData.get('subject') ?? '').trim(),
    body: String(formData.get('body') ?? '').trim(),
  });
  if (!result.ok) flash(backTo(draftId, contactId), 'err', result.reason);
  // The message now exists as sent; the draft it came from would only mislead.
  if (draftId) await discardDraft(u.id, draftId);
  flash(`/outreach/${result.threadId}`, 'msg', 'Recorded as sent from your own email. Replies will go '
    + 'to your inbox, not the portal — log them on the thread.');
}
