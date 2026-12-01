import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import type { Document } from 'mongodb';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { isSuppressed } from '@/lib/system';
import { innerJoin, leftJoin } from '@/lib/queries';
import { toChar } from '@/lib/tz';
import { requireUser } from '@/lib/session';
import { transportName, replyToFor } from '@/lib/mail';
import { Flash, SuppressedNotice } from '@/components/Flash';
import { Card, PageHeader, StatusBadge } from '@/components/ui';
import { followUp, logReplyManually, setStatus } from './actions';

export const dynamic = 'force-dynamic';

const STATUSES = ['draft','sent','replied','interested','declined','no_response','bounced'] as const;

type Thread = {
  id: string; subject: string; status: string; contact_id: string;
  business_name: string; business_email: string | null; sender: string;
  team_name: string | null; reply_token: string; suppressed: boolean;
};
type Msg = {
  id: string; direction: string; from_email: string; to_email: string;
  body_text: string | null; sent_at: string; delivery: string | null;
  error: string | null;
};

export default async function ThreadPage({
  params, searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ msg?: string; err?: string }>;
}) {
  const user = await requireUser();
  const { id } = await params;
  const { msg, err } = await searchParams;

  const data = await withUser(user.id, async (c) => {
    // Returns nothing for another team's thread -- the policy, not a check here.
    const [r] = await table(c, 'outreach_threads').aggregate<Document>([
      { $match: { _id: id } },
      ...innerJoin('contacts', 'contact_id', 'ct'),
      ...innerJoin('organizations', 'ct.organization_id', 'o'),
      ...innerJoin('profiles', 'sender_id', 'p'),
      ...leftJoin('teams', 'team_id', 'tm'),
    ]);
    if (!r) return null;
    const t: Thread = {
      id: r._id, subject: r.subject, status: r.status, contact_id: r.contact_id,
      reply_token: r.reply_token, business_name: r.o.name, business_email: r.ct.email ?? null,
      sender: r.p.full_name, team_name: r.tm?.name ?? null,
      suppressed: await isSuppressed(c, r.contact_id),
    };
    const m = (await table(c, 'messages').find({ thread_id: id }, { sort: { sent_at: 1 } }))
      .map((x): Msg => ({
        id: x._id, direction: x.direction, from_email: x.from_email, to_email: x.to_email,
        body_text: x.body_text ?? null, delivery: x.delivery ?? null, error: x.error ?? null,
        sent_at: toChar(x.sent_at, 'Mon DD, HH24:MI')!,
      }));
    return { t, m };
  });
  if (!data) notFound();
  const { t, m } = data;
  // A draft is edited on the compose page, not here.
  if (t.status === 'draft') redirect(`/outreach/new?draft=${t.id}`);
  const external = m.some((x) => x.delivery === 'external');
  const back = user.role === 'admin' && !t.team_name ? '/admin/email' : '/outreach';

  return (
    <>
      <PageHeader title={<>{t.subject} <StatusBadge status={t.status} /></>}
        right={<Link className="btn" href={back}>← Back</Link>}>
        {t.business_name} · {t.business_email ?? 'no email'} · {t.sender}
        {t.team_name ? ` (${t.team_name})` : ' (recruiting)'}
        {' · '}<a href={`/contacts/${t.contact_id}`}>contact timeline</a>
      </PageHeader>
      <Flash msg={msg} err={err} />

      <div className="workspace">
        <div className="stack">
          <Card title={`Messages (${m.length})`}>
            {m.length === 0 ? <p className="empty">Nothing recorded yet.</p> : (
              <ol className="timeline">
                {m.map((x) => (
                  <li key={x.id} className={x.direction === 'inbound' ? 'tone-green' : 'tone-primary'}>
                    <div className="row">
                      <strong>
                        {x.direction === 'inbound'
                          ? 'Reply'
                          : x.delivery === 'external' ? 'Sent from own email' : 'Sent'}
                      </strong>
                      {x.direction === 'outbound' && x.delivery && !['delivered', 'external'].includes(x.delivery)
                        && <StatusBadge status={x.delivery} tone={x.delivery === 'queued' ? 'amber' : 'red'} />}
                      <span className="hint">{x.sent_at} · {x.from_email} → {x.to_email}</span>
                    </div>
                    {x.error && <p className="flash bad" style={{ margin: '.4rem 0' }}>{x.error}</p>}
                    <div className="message-body">{x.body_text}</div>
                  </li>
                ))}
              </ol>
            )}
          </Card>

          {t.suppressed
            ? <SuppressedNotice />
            : (
              <form action={followUp}>
                <fieldset>
                  <legend>Send a follow-up</legend>
                  <p className="hint" style={{ marginTop: 0 }}>
                    Goes out on this same thread, so their reply lands here. Most replies come from a follow-up,
                    not the first email.
                    {transportName() === 'dev' && ' Test mode: nothing will actually be emailed.'}
                  </p>
                  <input type="hidden" name="thread_id" value={t.id} />
                  <input type="hidden" name="contact_id" value={t.contact_id} />
                  <div className="stack">
                    <label>Subject<input name="subject" required defaultValue={`Re: ${t.subject}`} /></label>
                    <label>Message<textarea name="body" rows={8} required
                      placeholder="Just following up in case this got buried..." /></label>
                    <div><button className="primary">Send follow-up</button></div>
                  </div>
                </fieldset>
              </form>
            )}

          {external && (
            <form action={logReplyManually}>
              <fieldset>
                <legend>Log a reply you received yourself</legend>
                <p className="hint" style={{ marginTop: 0 }}>
                  Only needed for mail sent from a personal account. Portal sends capture replies on their own.
                </p>
                <input type="hidden" name="thread_id" value={t.id} />
                <div className="stack">
                  <textarea name="body" rows={5} placeholder="Paste what they wrote back" />
                  <div><button>Save reply</button></div>
                </div>
              </fieldset>
            </form>
          )}
        </div>

        <aside>
          <form action={setStatus}>
            <fieldset>
              <legend>Status</legend>
              <input type="hidden" name="thread_id" value={t.id} />
              <div className="field-row">
                <select name="status" defaultValue={t.status}>
                  {STATUSES.map((s) => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}
                </select>
                <button>Update</button>
              </div>
            </fieldset>
          </form>
          <Card title="Replies">
            {external ? (
              <p style={{ margin: 0 }}>
                This thread includes mail sent from a personal account. Those replies go to that inbox,{' '}
                <strong>not here</strong>, so record them on the left. Portal sends still land automatically.
              </p>
            ) : (
              <p style={{ margin: 0 }}>
                Replies come back to <code>{replyToFor(t.reply_token)}</code> and attach themselves here.
              </p>
            )}
          </Card>
        </aside>
      </div>
    </>
  );
}
