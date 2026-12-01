'use server';
import { discardDraft, NOT_A_DRAFT, sendDraft } from '@/lib/drafts';
import { requireRole } from '@/lib/session';
import { flash } from '@/lib/flash';

const PAGE = '/admin/email';

export async function sendOne(formData: FormData) {
  const u = await requireRole('admin');
  const r = await sendDraft({
    actorId: u.id, actorName: u.full_name, actorEmail: u.email, teamId: null,
    draftId: String(formData.get('id')),
  });
  if (!r.ok) flash(PAGE, 'err', r.reason);
  flash(PAGE, 'msg', r.transport === 'dev' ? 'Recorded. RESEND_API_KEY is not set, so nothing was actually emailed.' : 'Sent.');
}

/**
 * Sends each ticked draft in turn. Stops at the first refusal (usually the
 * daily cap), so nothing is silently skipped; what was sent stays sent.
 */
export async function sendMany(formData: FormData) {
  const u = await requireRole('admin');
  const ids = [...new Set(formData.getAll('id').map(String))].filter(Boolean);
  if (!ids.length) flash(PAGE, 'err', 'Select at least one draft.');
  let sent = 0, skipped = 0;
  for (const id of ids) {
    const r = await sendDraft({ actorId: u.id, actorName: u.full_name, actorEmail: u.email, teamId: null, draftId: id });
    if (r.ok) { sent++; continue; }
    if (r.reason === NOT_A_DRAFT) { skipped++; continue; } // a ticked row that was not a draft
    flash(PAGE, 'err', `Sent ${sent} of ${ids.length}. Stopped: ${r.reason}`);
  }
  flash(PAGE, 'msg', `Sent ${sent} email${sent === 1 ? '' : 's'}.`
    + (skipped ? ` ${skipped} selected row${skipped === 1 ? ' was' : 's were'} not a draft.` : ''));
}

export async function discardOne(formData: FormData) {
  const u = await requireRole('admin');
  const ok = await discardDraft(u.id, String(formData.get('id')));
  flash(PAGE, ok ? 'msg' : 'err', ok ? 'Draft discarded.' : 'That draft was already sent or deleted.');
}

export async function discardMany(formData: FormData) {
  const u = await requireRole('admin');
  const ids = [...new Set(formData.getAll('id').map(String))].filter(Boolean);
  let n = 0;
  for (const id of ids) if (await discardDraft(u.id, id)) n++;
  flash(PAGE, 'msg', `Discarded ${n} draft${n === 1 ? '' : 's'}.`);
}
