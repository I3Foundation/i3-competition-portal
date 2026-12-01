import { redirect } from 'next/navigation';
import type { Document } from 'mongodb';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { activeSeasonId, isSuppressed, sendsLastDay } from '@/lib/system';
import { innerJoin } from '@/lib/queries';
import { requireUser } from '@/lib/session';
import { SEND_CAP_PER_DAY } from '@/lib/outreach';
import { renderTemplate, transportName } from '@/lib/mail';
import { composeLinks } from '@/lib/compose';
import { Flash, SuppressedNotice } from '@/components/Flash';
import { Badge, Card, PageHeader } from '@/components/ui';
import { markSentExternally, saveDraftAction, send } from './actions';

export const dynamic = 'force-dynamic';

type Target = {
  id: string; name: string; email: string | null; owner_name: string | null;
  suppressed: boolean; org_kind: string; unsubscribe_token: string;
};
type Tmpl = { id: string; name: string; subject: string; body_text: string };

/**
 * Compose one email: from a template, or from a saved draft (?draft=<thread>).
 * Picking a template replaces the text; Save draft keeps it for later.
 */
export default async function Compose(
  { searchParams }: { searchParams: Promise<{ contact?: string; draft?: string; tmpl?: string; err?: string; msg?: string }> },
) {
  const user = await requireUser();
  const { contact, draft, tmpl, err, msg } = await searchParams;
  if (!contact && !draft) redirect(user.role === 'admin' ? '/admin/email' : '/businesses');

  const data = await withUser(user.id, async (c) => {
    // A draft names its own contact; the policy hides other teams' drafts.
    const saved = draft
      ? await table(c, 'outreach_threads').findOne({ _id: draft, status: 'draft' })
      : null;
    if (draft && !saved) return null;
    const contactId = saved?.contact_id ?? contact!;
    const [ct] = await table(c, 'contacts').aggregate<Document>([
      { $match: { _id: contactId } }, ...innerJoin('organizations', 'organization_id', 'o'),
    ]);
    if (!ct) return null;
    const target: Target = {
      id: ct._id, name: ct.o.name, email: ct.email ?? null, owner_name: ct.full_name ?? null,
      org_kind: ct.o.kind, unsubscribe_token: ct.unsubscribe_token,
      suppressed: await isSuppressed(c, ct._id),
    };
    return {
      target,
      draft: saved ? { id: saved._id as string, subject: saved.subject as string, body: (saved.draft_body ?? '') as string } : null,
      templates: (await table(c, 'email_templates').find(
        { kind: ct.kind, season_id: await activeSeasonId(c) }, { sort: { name: 1 } }))
        .map((t): Tmpl => ({ id: t._id, name: t.name, subject: t.subject, body_text: t.body_text })),
      used: await sendsLastDay(c, user.team_id, user.id),
    };
  });
  if (!data) redirect(user.role === 'admin' ? '/admin/email' : '/outreach');
  const { target, templates, used } = data;

  // A saved draft's text wins unless a template was picked explicitly.
  const useDraft = data.draft && !tmpl;
  const chosen = useDraft ? null : templates.find((t) => t.id === tmpl) ?? templates[0] ?? null;
  const vars = { first_name: target.owner_name, org_name: target.name, sender_name: user.full_name };
  const subject = useDraft ? data.draft!.subject : renderTemplate(chosen?.subject ?? '', vars);
  const bodyText = useDraft ? data.draft!.body : renderTemplate(chosen?.body_text ?? '', vars);
  const links = target.email && !target.suppressed
    ? composeLinks({ to: target.email, subject, body: bodyText, unsubscribeToken: target.unsubscribe_token })
    : null;
  const base = data.draft ? `/outreach/new?draft=${data.draft.id}` : `/outreach/new?contact=${target.id}`;
  const cannotSend = target.suppressed || !target.email;

  return (
    <>
      <PageHeader title={<>Email {target.name} {data.draft && <Badge tone="primary">draft</Badge>}</>}>
        To {target.owner_name ? `${target.owner_name} · ` : ''}
        {target.email ?? 'no email on file'} · {used}/{SEND_CAP_PER_DAY} portal sends used today
      </PageHeader>
      <Flash msg={msg} err={err} />

      {target.suppressed && <SuppressedNotice />}
      {transportName() === 'dev' && (
        <p className="flash bad">
          Test mode: <code>RESEND_API_KEY</code> is not set, so a portal send is recorded but nothing is delivered.
        </p>
      )}

      <div className="workspace">
        <div className="stack">
          {templates.length > 0 && (
            <div className="chips" style={{ border: 0, padding: 0 }}>
              <span className="hint" style={{ marginRight: '.25rem' }}>Template:</span>
              {templates.map((t) => (
                <a key={t.id} href={`${base}&tmpl=${t.id}`} className={`chip${t.id === chosen?.id ? ' on' : ''}`}>{t.name}</a>
              ))}
            </div>
          )}

          <form action={send} id="portal-send">
            <fieldset>
              <legend>Message</legend>
              <input type="hidden" name="contact_id" value={target.id} />
              {data.draft && <input type="hidden" name="draft_id" value={data.draft.id} />}
              <div className="stack">
                <label>Subject<input name="subject" required defaultValue={subject} key={`s-${chosen?.id}-${useDraft}`} /></label>
                <label>Body<textarea name="body" rows={18} required defaultValue={bodyText} key={`b-${chosen?.id}-${useDraft}`} /></label>
                <p className="hint" style={{ margin: 0 }}>
                  An unsubscribe line is added at the bottom either way.
                  {templates.length > 0 && ' Picking a template replaces the text above.'}
                </p>
                <div className="row">
                  <button className="primary" disabled={cannotSend}>
                    {cannotSend ? 'Cannot send' : 'Send from portal'}
                  </button>
                  <button formAction={saveDraftAction}>Save draft</button>
                </div>
              </div>
            </fieldset>
          </form>
        </div>

        <aside>
          <Card title="Send from the portal">
            <p style={{ marginTop: 0 }}>
              Goes out as <em>{user.full_name} (I³ Competition)</em>. Replies come back <strong>into the portal
              automatically</strong>, and bounces update the suppression list.
            </p>
            <p className="hint" style={{ marginBottom: 0 }}>
              Weaker delivery into school districts, which filter young sending domains hard.
            </p>
          </Card>

          <Card title="Or send from your own email">
            <p style={{ marginTop: 0 }}>
              Opens your mail app with this message filled in. <strong>Better odds of reaching a school
              inbox</strong>, but replies go to your inbox, so log them on the thread yourself.
            </p>
            {links === null
              ? <p className="empty">Unavailable: no address, or the contact has opted out.</p>
              : (
                <div className="stack">
                  {links.tooLong && (
                    <p className="flash bad" style={{ margin: 0 }}>
                      This message is long enough that some mail apps cut the link short. Copy the body in once your
                      mail app opens.
                    </p>
                  )}
                  <div className="row">
                    <a className="btn" href={links.gmail} target="_blank" rel="noreferrer">Open in Gmail</a>
                    <a className="btn" href={links.mailto}>Default mail app</a>
                  </div>
                  <p className="hint" style={{ margin: 0 }}>
                    These use the text as last saved. Save a draft first if you edited it.
                  </p>
                  <form action={markSentExternally}>
                    <input type="hidden" name="contact_id" value={target.id} />
                    {data.draft && <input type="hidden" name="draft_id" value={data.draft.id} />}
                    <input type="hidden" name="subject" value={subject} />
                    <input type="hidden" name="body" value={bodyText} />
                    <button>I sent it — record this</button>
                  </form>
                </div>
              )}
          </Card>
        </aside>
      </div>
    </>
  );
}
