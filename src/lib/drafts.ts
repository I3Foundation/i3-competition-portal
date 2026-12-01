import 'server-only';
import { withUser } from './db';
import { table } from './authz';
import { isSuppressed } from './system';
import { renderTemplate } from './mail';
import { sendOutreach, type SendOutcome } from './outreach';

/**
 * Drafts are outreach threads with status 'draft' and the unsent body in
 * draft_body. They go through the same access policy as every other thread,
 * so a team sees only its own drafts and an admin sees all of them. Sending
 * one reuses the thread, via sendOutreach's threadId.
 */

export const NOT_A_DRAFT = 'That draft was already sent or deleted.';

export type DraftInput = {
  actorId: string;
  teamId: string | null;
  contactId: string;
  subject: string;
  body: string;
  /** An existing draft to overwrite; omitted to start a new one. */
  draftId?: string | null;
};

/** Creates or updates a draft. Returns its thread id, or an error message. */
export async function saveDraft(d: DraftInput): Promise<{ ok: true; id: string } | { ok: false; reason: string }> {
  const subject = d.subject.trim().slice(0, 300);
  const body = d.body.slice(0, 20000);
  if (!subject) return { ok: false, reason: 'A draft needs a subject.' };
  return withUser(d.actorId, async (c) => {
    const threads = table(c, 'outreach_threads');
    if (d.draftId) {
      const updated = await threads.update({ _id: d.draftId, status: 'draft' },
        { $set: { subject, draft_body: body, last_activity_at: new Date() } });
      if (!updated.length) return { ok: false as const, reason: NOT_A_DRAFT };
      return { ok: true as const, id: d.draftId };
    }
    const ct = await table(c, 'contacts').findOne({ _id: d.contactId });
    if (!ct) return { ok: false as const, reason: 'That contact is not visible to you.' };
    const t = await threads.insert({
      contact_id: d.contactId, team_id: d.teamId, sender_id: d.actorId,
      subject, status: 'draft', draft_body: body,
    });
    return { ok: true as const, id: t._id as string };
  });
}

/** Sends a saved draft exactly as saved. */
export async function sendDraft(opts: {
  actorId: string; actorName: string; actorEmail: string; teamId: string | null; draftId: string;
}): Promise<SendOutcome> {
  const draft = await withUser(opts.actorId, (c) =>
    table(c, 'outreach_threads').findOne({ _id: opts.draftId, status: 'draft' }));
  if (!draft) return { ok: false, reason: NOT_A_DRAFT };
  return sendOutreach({
    actorId: opts.actorId, actorName: opts.actorName, actorEmail: opts.actorEmail,
    contactId: draft.contact_id, teamId: opts.teamId, threadId: draft._id,
    subject: draft.subject, body: draft.draft_body ?? '',
  });
}

/** Deletes a draft. Sent threads are history and are never deleted here. */
export async function discardDraft(actorId: string, draftId: string): Promise<boolean> {
  return withUser(actorId, async (c) =>
    (await table(c, 'outreach_threads').remove({ _id: draftId, status: 'draft' })) > 0);
}

/**
 * One personalised draft per contact from a template. Contacts that are
 * suppressed, have no email, or already have a draft are skipped and counted.
 */
export async function draftFromTemplate(opts: {
  actorId: string; actorName: string; teamId: string | null; templateId: string; contactIds: string[];
}): Promise<{ created: number; skipped: number } | { error: string }> {
  return withUser(opts.actorId, async (c) => {
    const tmpl = await table(c, 'email_templates').findOne({ _id: opts.templateId });
    if (!tmpl) return { error: 'Pick a template.' };
    let created = 0, skipped = 0;
    for (const id of opts.contactIds) {
      const ct = await table(c, 'contacts').findOne({ _id: id });
      const hasDraft = ct && await table(c, 'outreach_threads').findOne({ contact_id: id, status: 'draft' });
      if (!ct || !ct.email || ct.kind !== tmpl.kind || hasDraft || await isSuppressed(c, id)) { skipped++; continue; }
      const org = await table(c, 'organizations').findOne({ _id: ct.organization_id });
      const vars = { first_name: ct.full_name ?? null, org_name: org?.name ?? null, sender_name: opts.actorName };
      await table(c, 'outreach_threads').insert({
        contact_id: id, team_id: opts.teamId, sender_id: opts.actorId, status: 'draft',
        subject: renderTemplate(tmpl.subject, vars), draft_body: renderTemplate(tmpl.body_text, vars),
      });
      created++;
    }
    return { created, skipped };
  });
}
