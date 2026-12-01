import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { activeSeasonId } from '@/lib/system';
import { renderTemplate } from '@/lib/mail';
import { STARTER_TEMPLATES } from '@/lib/templates';
import { requireRole } from '@/lib/session';
import { Flash } from '@/components/Flash';
import { DataSheet } from '@/components/DataSheet';
import { Workspace } from '@/components/Workspace';
import { Card, PageHeader } from '@/components/ui';
import { addStarterTemplates, deleteTemplate, saveTemplate } from './actions';

export const dynamic = 'force-dynamic';

const AUDIENCE: Record<string, string> = { teacher: 'Teachers (recruiting)', business_owner: 'Business owners (teams)' };

export default async function Templates(
  { searchParams }: { searchParams: Promise<{ msg?: string; err?: string; edit?: string; new?: string }> },
) {
  const user = await requireRole('admin');
  const sp = await searchParams;

  const templates = await withUser(user.id, async (c) =>
    (await table(c, 'email_templates').find({ season_id: await activeSeasonId(c) }, { sort: { kind: 1, name: 1 } }))
      .map((t) => ({ id: t._id as string, name: t.name as string, kind: t.kind as string,
        subject: t.subject as string, body_text: t.body_text as string })));

  const have = new Set(templates.map((t) => `${t.kind}:${t.name}`));
  const missingStarters = STARTER_TEMPLATES.filter((s) => !have.has(`${s.kind}:${s.name}`)).length;
  const editing = templates.find((t) => t.id === sp.edit) ?? null;
  const showForm = Boolean(editing) || sp.new !== undefined || templates.length === 0;
  const sample = { first_name: 'Jordan Lee', org_name: 'Example High School', sender_name: user.full_name };

  return (
    <>
      <PageHeader title="Email templates" right={<a className="btn primary" href="/admin/templates?new">New template</a>}>
        Prefilled emails for recruiting teachers and for teams approaching businesses. Pick one when composing,
        or draft many at once from the Recruiting sheet.
      </PageHeader>
      <Flash msg={sp.msg} err={sp.err} />
      <Workspace
        sheet={
          <DataSheet
            storageKey="templates"
            csvName="templates"
            columns={[
              { key: 'name', label: 'Template' },
              { key: 'kind', label: 'For', kind: 'badge' },
              { key: 'subject', label: 'Subject' },
            ]}
            rows={templates.map((t) => ({
              id: t.id,
              cells: { name: t.name, kind: t.kind, subject: t.subject },
              links: { name: `/admin/templates?edit=${t.id}` },
              tags: [t.kind],
              tone: t.id === editing?.id ? 'primary' : undefined,
              actions: <a className="btn sm" href={`/admin/templates?edit=${t.id}`}>Edit</a>,
            }))}
            chips={[{ tag: 'teacher', label: 'Teachers' }, { tag: 'business_owner', label: 'Business owners' }]}
            empty="No templates yet. Add the starter set on the right to get going."
          />
        }
        summary={
          <>
            {missingStarters > 0 && (
              <Card title="Starter templates">
                <p style={{ marginTop: 0 }}>
                  {missingStarters} ready-made template{missingStarters === 1 ? '' : 's'} for first contact,
                  follow-ups and next steps. You can edit them after adding.
                </p>
                <form action={addStarterTemplates}><button className="primary">Add starter templates</button></form>
              </Card>
            )}

            {showForm && (
              <form action={saveTemplate} key={editing?.id ?? 'new'}>
                <fieldset>
                  <legend>{editing ? `Edit “${editing.name}”` : 'New template'}</legend>
                  {editing && <input type="hidden" name="id" value={editing.id} />}
                  <div className="stack">
                    <label>Name<input name="name" required defaultValue={editing?.name} /></label>
                    <label>For
                      <select name="kind" defaultValue={editing?.kind ?? 'teacher'}>
                        {Object.entries(AUDIENCE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                      </select>
                    </label>
                    <label>Subject<input name="subject" required defaultValue={editing?.subject} /></label>
                    <label>Body<textarea name="body_text" rows={12} required defaultValue={editing?.body_text} /></label>
                    <div className="row">
                      <button className="primary">Save template</button>
                      {editing && <a className="btn ghost" href="/admin/templates">Cancel</a>}
                    </div>
                  </div>
                </fieldset>
              </form>
            )}
            {editing && (
              <form action={deleteTemplate}>
                <input type="hidden" name="id" value={editing.id} />
                <button className="danger sm">Delete this template</button>
              </form>
            )}

            {editing && (
              <Card title="Preview">
                <p style={{ margin: '0 0 .4rem' }}><strong>{renderTemplate(editing.subject, sample)}</strong></p>
                <div style={{ whiteSpace: 'pre-wrap', fontSize: '.85rem' }}>{renderTemplate(editing.body_text, sample)}</div>
                <p className="hint" style={{ margin: '.6rem 0 0' }}>Shown with sample names. An unsubscribe line is added when sent.</p>
              </Card>
            )}

            <Card title="Placeholders">
              <ul className="plain" style={{ fontSize: '.85rem' }}>
                <li><code>{'{{first_name}}'}</code> the recipient&apos;s first name (or full name after a title like Dr.)</li>
                <li><code>{'{{org_name}}'}</code> their school or business</li>
                <li><code>{'{{sender_name}}'}</code> whoever sends it</li>
              </ul>
            </Card>
          </>
        }
      />
    </>
  );
}
