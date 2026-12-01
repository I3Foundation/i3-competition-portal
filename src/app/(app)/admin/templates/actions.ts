'use server';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { ENUMS, isDuplicate } from '@/lib/schema';
import { activeSeasonId } from '@/lib/system';
import { STARTER_TEMPLATES } from '@/lib/templates';
import { requireRole } from '@/lib/session';
import { flash } from '@/lib/flash';

const PAGE = '/admin/templates';

/** Creates a template, or updates one when `id` is set. */
export async function saveTemplate(formData: FormData) {
  const u = await requireRole('admin');
  const id = String(formData.get('id') ?? '') || null;
  const name = String(formData.get('name') ?? '').trim().slice(0, 120);
  const kind = String(formData.get('kind') ?? '');
  const subject = String(formData.get('subject') ?? '').trim().slice(0, 300);
  const body = String(formData.get('body_text') ?? '').replace(/\r\n/g, '\n').trim().slice(0, 20000);
  const back = id ? `${PAGE}?edit=${id}` : PAGE;
  if (!name || !subject || !body) flash(back, 'err', 'Name, subject and body are all required.');
  if (!(ENUMS.contact_kind as readonly string[]).includes(kind)) flash(back, 'err', 'Pick who the template is for.');

  let savedId = id;
  try {
    await withUser(u.id, async (c) => {
      const t = table(c, 'email_templates');
      if (id) {
        await t.update({ _id: id }, { $set: { name, kind, subject, body_text: body } });
      } else {
        savedId = (await t.insert({ season_id: await activeSeasonId(c), name, kind, subject, body_text: body }))._id;
      }
    });
  } catch (e: unknown) {
    flash(back, 'err', isDuplicate(e) ? 'There is already a template with that name for that audience.' : 'Could not save the template.');
  }
  flash(`${PAGE}?edit=${savedId}`, 'msg', 'Template saved.');
}

export async function deleteTemplate(formData: FormData) {
  const u = await requireRole('admin');
  await withUser(u.id, (c) => table(c, 'email_templates').remove({ _id: String(formData.get('id')) }));
  flash(PAGE, 'msg', 'Template deleted. Emails already sent from it are unaffected.');
}

/** Adds any starter template this season does not already have (matched by audience and name). */
export async function addStarterTemplates() {
  const u = await requireRole('admin');
  const added = await withUser(u.id, async (c) => {
    const season = await activeSeasonId(c);
    if (!season) return -1;
    const t = table(c, 'email_templates');
    let n = 0;
    for (const s of STARTER_TEMPLATES) {
      if (await t.findOne({ season_id: season, kind: s.kind, name: s.name })) continue;
      await t.insert({ season_id: season, ...s });
      n++;
    }
    return n;
  });
  if (added < 0) flash(PAGE, 'err', 'There is no active season to add templates to.');
  flash(PAGE, 'msg', added ? `Added ${added} starter template${added === 1 ? '' : 's'}.` : 'You already have every starter template.');
}
