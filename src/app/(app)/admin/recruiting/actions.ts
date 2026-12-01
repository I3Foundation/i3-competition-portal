'use server';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { activeSeasonId } from '@/lib/system';
import { requireRole } from '@/lib/session';
import { flash } from '@/lib/flash';
import { draftFromTemplate } from '@/lib/drafts';

const PAGE = '/admin/recruiting';

// Helpers below are NOT exported: every export of a 'use server' file is a
// public endpoint, and these take a user id as an argument.

/** Append-only audit of anything that happens to a contact. */
async function logEvent(contactId: string, kind: string, userId: string, detail: object = {}) {
  await withUser(userId, (c) =>
    table(c, 'contact_events').insert({ contact_id: contactId, kind, actor_id: userId, detail }));
}

/** Creates a thread if none exists, otherwise moves the newest one. */
async function upsertThread(contactId: string, status: string, userId: string, subject: string) {
  await withUser(userId, async (c) => {
    const threads = table(c, 'outreach_threads');
    // Drafts are unsent mail; marking contacted must not turn one into a send.
    const latest = await threads.findOne(
      { contact_id: contactId, status: { $ne: 'draft' } }, { sort: { last_activity_at: -1 } });
    if (latest) {
      await threads.update({ _id: latest._id }, { $set: { status, last_activity_at: new Date() } });
    } else {
      await threads.insert({ contact_id: contactId, team_id: null, sender_id: userId, subject, status });
    }
  });
}

/** Records an invitation sent outside the portal. */
async function recordContacted(id: string, userId: string) {
  await upsertThread(id, 'sent', userId, 'I3 Competition invitation');
  await logEvent(id, 'contacted', userId);
}

export async function logContact(formData: FormData) {
  const u = await requireRole('admin');
  await recordContacted(String(formData.get('id')), u.id);
  flash(PAGE, 'msg', 'Marked as contacted today.');
}

/** "Mark contacted" for every row ticked in the sheet. */
export async function bulkLogContact(formData: FormData) {
  const u = await requireRole('admin');
  const ids = [...new Set(formData.getAll('id').map(String))].filter(Boolean);
  if (!ids.length) flash(PAGE, 'err', 'Select at least one teacher.');
  for (const id of ids) await recordContacted(id, u.id);
  flash(PAGE, 'msg', `Marked ${ids.length} teacher${ids.length === 1 ? '' : 's'} as contacted today.`);
}

/**
 * A personalised draft from a template for every ticked teacher. Nothing is
 * sent: the drafts wait on the Email tab for review.
 */
export async function bulkDraft(formData: FormData) {
  const u = await requireRole('admin');
  const ids = [...new Set(formData.getAll('id').map(String))].filter(Boolean);
  if (!ids.length) flash(PAGE, 'err', 'Select at least one teacher.');
  const result = await draftFromTemplate({
    actorId: u.id, actorName: u.full_name, teamId: null,
    templateId: String(formData.get('template_id') ?? ''), contactIds: ids,
  });
  if ('error' in result) flash(PAGE, 'err', result.error);
  flash('/admin/email', 'msg', `Drafted ${result.created} email${result.created === 1 ? '' : 's'}`
    + (result.skipped ? ` (${result.skipped} skipped: no address, opted out, or already drafted)` : '')
    + '. Review and send them below.');
}

/** Columns an admin may edit in place on the Recruiting sheet. */
const CONTACT_FIELDS = ['role_title', 'notes'] as const;

/** Inline edit of one cell. Blank clears it. Logged to the contact's timeline. */
export async function editContact(formData: FormData) {
  const u = await requireRole('admin');
  const id = String(formData.get('id'));
  const field = String(formData.get('field'));
  if (!(CONTACT_FIELDS as readonly string[]).includes(field)) flash(PAGE, 'err', 'That column cannot be edited.');
  const value = String(formData.get('value') ?? '').trim().slice(0, 2000) || null;
  const changed = await withUser(u.id, (c) =>
    table(c, 'contacts').update({ _id: id, kind: 'teacher' }, { $set: { [field]: value } }));
  if (!changed.length) flash(PAGE, 'err', 'That teacher no longer exists.');
  await logEvent(id, 'edited', u.id, { field });
  flash(PAGE, 'msg', 'Saved.');
}

export async function markReplied(formData: FormData) {
  const u = await requireRole('admin');
  const id = String(formData.get('id'));
  await upsertThread(id, 'replied', u.id, 'I3 Competition invitation');
  await logEvent(id, 'replied', u.id);
  flash(PAGE, 'msg', 'Marked as replied.');
}

/**
 * Temporary delivery failure. Recorded for visibility, but blocks=false so the
 * contact STAYS in the follow-up queue. Suppressing on a single soft bounce is
 * Mautic's #9190 bug and the thing this whole table exists to avoid.
 */
export async function markSoftBounce(formData: FormData) {
  const u = await requireRole('admin');
  const id = String(formData.get('id'));
  await withUser(u.id, (c) => table(c, 'suppressions').insert({
    contact_id: id, channel: 'email', reason: 'soft_bounce', blocks: false, source: 'organiser', created_by: u.id,
  }));
  await logEvent(id, 'suppressed', u.id, { reason: 'soft_bounce', blocks: false });
  flash(PAGE, 'msg', 'Soft bounce recorded. They remain in the follow-up queue — a full mailbox '
    + 'is not a dead address.');
}

/** Permanently bad address. Blocks sending; history is kept, not overwritten. */
export async function markUnsendable(formData: FormData) {
  const u = await requireRole('admin');
  const id = String(formData.get('id'));
  await withUser(u.id, (c) => table(c, 'suppressions').insert({
    contact_id: id, channel: 'email', reason: 'invalid_address', blocks: true, source: 'organiser', created_by: u.id,
  }));
  await upsertThread(id, 'bounced', u.id, 'I3 Competition invitation');
  await logEvent(id, 'suppressed', u.id, { reason: 'invalid_address', blocks: true });
  flash(PAGE, 'msg', 'Marked unsendable. They will stay out of the follow-up queue.');
}

export async function importRows(formData: FormData) {
  const u = await requireRole('admin');
  const raw = String(formData.get('tsv') ?? '').trim();
  if (!raw) flash(PAGE, 'err', 'Nothing pasted.');

  const lines = raw.split(/\r?\n/).filter((l) => l.trim() !== '');
  if (/teacher/i.test(lines[0]) && /email/i.test(lines[0])) lines.shift();

  let added = 0, skipped = 0, schools = 0;
  const problems: string[] = [];

  await withUser(u.id, async (c) => {
    const season = await activeSeasonId(c);
    const orgs = table(c, 'organizations');
    const contacts = table(c, 'contacts');
    for (const line of lines) {
      const [name, email, school, reply, lastContacted, notes] =
        line.split('\t').map((x) => (x ?? '').trim());
      if (!school) { problems.push(`no school: ${line.slice(0, 40)}`); continue; }

      // Find or create the school. organizations is case-insensitive, so
      // "Example High" and "example high" are the same school.
      let org = await orgs.findOne({ season_id: season, kind: 'school', name: school });
      if (!org) {
        org = await orgs.insert({ season_id: season, kind: 'school', name: school, added_by: u.id });
        schools++;
      }

      // Read delivery state out of the free-text Notes column the spreadsheet
      // used. The soft/hard split matters: a spreadsheet saying "mailbox full"
      // must not permanently suppress, so it is imported as a non-blocking
      // soft bounce. Anything clearly terminal blocks.
      const n = notes ?? '';
      const soft = /soft bounce|mailbox full|over quota|try again|temporar/i.test(n);
      const dead = !soft && /unable to send|hard bounce|bounced|invalid|bad address|no such/i.test(n);

      // Emails already in the registry are skipped, so re-pasting is safe.
      if (email && await contacts.findOne({ season_id: season, email })) { skipped++; continue; }
      const contact = await contacts.insert({
        organization_id: org._id, kind: 'teacher',
        full_name: name || null, email: email || null, notes: notes || null, added_by: u.id,
      });
      added++;
      const contactId = contact._id;

      if (soft || dead) {
        await table(c, 'suppressions').insert({
          contact_id: contactId, channel: 'email', reason: soft ? 'soft_bounce' : 'invalid_address',
          blocks: !soft, comment: `Imported from spreadsheet notes: ${n.slice(0, 120)}`,
          source: 'import', created_by: u.id,
        });
      }

      await table(c, 'contact_events').insert({
        contact_id: contactId, kind: 'imported', actor_id: u.id, detail: { school, soft, dead },
      });

      const repliedYes = /^y/i.test(reply ?? '');
      const when = lastContacted ? new Date(lastContacted) : null;
      const valid = when && !Number.isNaN(when.getTime());
      if (valid || repliedYes || dead) {
        await table(c, 'outreach_threads').insert({
          contact_id: contactId, team_id: null, sender_id: u.id, subject: 'Imported from spreadsheet',
          status: dead ? 'bounced' : repliedYes ? 'replied' : 'sent',
          last_activity_at: valid ? when! : new Date(),
        });
      }
    }
  });

  flash(PAGE, 'msg', `Imported ${added} contact(s) across ${schools} new school(s). `
    + `${skipped} already present.`
    + (problems.length ? ` ${problems.length} row(s) skipped: ${problems.slice(0, 3).join('; ')}` : ''));
}
