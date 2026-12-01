import type { Document } from 'mongodb';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { sendsLastDay } from '@/lib/system';
import { innerJoin } from '@/lib/queries';
import { SEND_CAP_PER_DAY } from '@/lib/outreach';
import { transportName } from '@/lib/mail';
import { toChar } from '@/lib/tz';
import { requireRole } from '@/lib/session';
import { Flash } from '@/components/Flash';
import { DataSheet } from '@/components/DataSheet';
import { Workspace } from '@/components/Workspace';
import { BarList, Card, PageHeader, Stat, pct } from '@/components/ui';
import { discardMany, discardOne, sendMany, sendOne } from './actions';

export const dynamic = 'force-dynamic';

/**
 * The organisers' mailbox: every recruiting email (threads with no team),
 * drafts first. Team outreach to businesses is on the Outreach tab.
 */
export default async function Email(
  { searchParams }: { searchParams: Promise<{ msg?: string; err?: string }> },
) {
  const user = await requireRole('admin');
  const { msg, err } = await searchParams;

  const data = await withUser(user.id, async (c) => {
    const rows = (await table(c, 'outreach_threads').aggregate<Document>([
      { $match: { team_id: null } },
      ...innerJoin('contacts', 'contact_id', 'ct'),
      ...innerJoin('organizations', 'ct.organization_id', 'o'),
      { $lookup: {
        from: 'messages', localField: '_id', foreignField: 'thread_id', as: 'replies',
        pipeline: [{ $match: { direction: 'inbound' } }, { $project: { _id: 1 } }],
      } },
      { $sort: { last_activity_at: -1 } },
    ])).map((t) => ({
      id: t._id as string, contactId: t.ct._id as string, to: t.ct.full_name ?? t.ct.email ?? '(no name)',
      email: t.ct.email ?? null, org: t.o.name as string, subject: t.subject as string, status: t.status as string,
      last: toChar(t.last_activity_at, 'YYYY-MM-DD HH24:MI'), lastMs: (t.last_activity_at as Date).getTime(),
      replies: t.replies.length as number,
      preview: t.status === 'draft' ? String(t.draft_body ?? '').slice(0, 140).replace(/\s+/g, ' ') : null,
    }));
    return { rows, used: await sendsLastDay(c, null, user.id) };
  });

  const rows = data.rows;
  const drafts = rows.filter((r) => r.status === 'draft');
  const weekAgo = Date.now() - 7 * 86400e3;
  const sentWeek = rows.filter((r) => r.status !== 'draft' && r.lastMs > weekAgo).length;
  const sent = rows.filter((r) => r.status !== 'draft');
  const replied = sent.filter((r) => r.status === 'replied' || r.status === 'interested').length;
  const left = Math.max(0, SEND_CAP_PER_DAY - data.used);

  return (
    <>
      <PageHeader title="Email" right={
        <span className="row">
          <a className="btn" href="/admin/templates">Templates</a>
          <a className="btn primary" href="/admin/recruiting?view=never">Write to teachers</a>
        </span>
      }>
        Recruiting email sent from the portal. Draft many at once from the Recruiting sheet (tick rows, then
        <strong> Draft emails</strong>), review them here, then send. Replies land on each thread automatically.
      </PageHeader>
      <Flash msg={msg} err={err} />
      {transportName() === 'dev' && (
        <p className="flash bad">
          Email is in test mode: <code>RESEND_API_KEY</code> is not set, so sends are recorded but nothing is delivered.
        </p>
      )}
      <Workspace
        sheet={
          <DataSheet
            storageKey="email"
            csvName="email"
            defaultTag={drafts.length ? 'draft' : null}
            columns={[
              { key: 'to', label: 'To', sub: 'email' },
              { key: 'org', label: 'School' },
              { key: 'subject', label: 'Subject', sub: 'preview' },
              { key: 'status', label: 'Status', kind: 'badge' },
              { key: 'replies', label: 'Replies', kind: 'num' },
              { key: 'last', label: 'Last activity', kind: 'date' },
            ]}
            rows={rows.map((r) => ({
              id: r.id,
              cells: { to: r.to, email: r.email, org: r.org, subject: r.subject, preview: r.preview,
                status: r.status, replies: r.replies || null, last: r.last },
              links: { subject: r.status === 'draft' ? `/outreach/new?draft=${r.id}` : `/outreach/${r.id}`,
                to: `/contacts/${r.contactId}` },
              tags: [r.status === 'draft' ? 'draft' : 'sent', ...(r.replies ? ['replies'] : [])],
              tone: r.status === 'draft' ? 'primary' : r.replies ? 'green' : undefined,
              actions: r.status === 'draft' ? (
                <>
                  <a className="btn sm" href={`/outreach/new?draft=${r.id}`}>Edit</a>
                  <form className="inline" action={sendOne}>
                    <input type="hidden" name="id" value={r.id} />
                    <button className="primary" disabled={!r.email}>Send</button>
                  </form>
                  <form className="inline" action={discardOne}>
                    <input type="hidden" name="id" value={r.id} />
                    <button className="danger">Discard</button>
                  </form>
                </>
              ) : <a className="btn sm" href={`/outreach/${r.id}`}>Open</a>,
            }))}
            chips={[
              { tag: 'draft', label: 'Drafts' }, { tag: 'sent', label: 'Sent' }, { tag: 'replies', label: 'Has replies' },
            ]}
            bulk={[
              { label: 'Send drafts', action: sendMany },
              { label: 'Discard drafts', action: discardMany },
            ]}
            empty="No email yet. Tick teachers on the Recruiting sheet and choose Draft emails."
          />
        }
        summary={
          <>
            <div className="stats two">
              <Stat label="Drafts waiting" value={drafts.length} tone="primary" />
              <Stat label="Sends left today" value={left} hint={`${data.used} of ${SEND_CAP_PER_DAY} used`}
                tone={left ? 'green' : 'red'} />
              <Stat label="Sent this week" value={sentWeek} tone="blue" />
              <Stat label="Reply rate" value={pct(replied, sent.length)} hint={`${replied} of ${sent.length}`} tone="green" />
            </div>
            <Card title="Mailbox">
              <BarList total={rows.length || 1} items={[
                { label: 'draft', n: drafts.length, tone: 'primary' },
                ...['sent', 'replied', 'interested', 'no_response', 'declined', 'bounced']
                  .map((s) => ({ label: s, n: rows.filter((r) => r.status === s).length }))
                  .filter((i) => i.n > 0),
              ]} />
            </Card>
            <Card title="Why a daily limit?">
              <p className="hint" style={{ margin: 0 }}>
                A new sending domain that sends lots of cold email at once gets filtered as spam by school districts.
                The cap ({SEND_CAP_PER_DAY}/day) protects it. Opted-out and bad addresses are always skipped.
              </p>
            </Card>
          </>
        }
      />
    </>
  );
}
