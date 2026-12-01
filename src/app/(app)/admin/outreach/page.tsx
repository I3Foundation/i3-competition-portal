import type { Document } from 'mongodb';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { ENUMS } from '@/lib/schema';
import { innerJoin, leftJoin } from '@/lib/queries';
import { daysSince, toChar } from '@/lib/tz';
import { requireRole } from '@/lib/session';
import { DataSheet } from '@/components/DataSheet';
import { Workspace } from '@/components/Workspace';
import { BarList, Card, PageHeader, Stat, pct } from '@/components/ui';

export const dynamic = 'force-dynamic';

/** Every team's business outreach. Recruiting threads (no team) live on the Recruiting tab. */
export default async function AdminOutreach() {
  const user = await requireRole('admin');

  const rows = await withUser(user.id, async (c) =>
    (await table(c, 'outreach_threads').aggregate<Document>([
      { $match: { team_id: { $ne: null } } },
      ...innerJoin('contacts', 'contact_id', 'ct'),
      ...innerJoin('organizations', 'ct.organization_id', 'o'),
      ...leftJoin('teams', 'team_id', 'tm'),
      ...leftJoin('profiles', 'sender_id', 'p'),
      { $lookup: {
        from: 'messages', localField: '_id', foreignField: 'thread_id', as: 'replies',
        pipeline: [{ $match: { direction: 'inbound' } }, { $project: { _id: 1 } }],
      } },
      { $sort: { last_activity_at: -1 } },
    ])).map((t) => ({
      id: t._id as string, team: t.tm?.name ?? '—', business: t.o.name as string, contact: t.ct.full_name ?? null,
      email: t.ct.email ?? null, subject: t.subject as string, status: t.status as string,
      sender: t.p?.full_name ?? null, replies: t.replies.length as number,
      last: toChar(t.last_activity_at, 'YYYY-MM-DD'), quiet: daysSince(t.last_activity_at),
    })));

  const total = rows.length;
  const replied = rows.filter((r) => r.status === 'replied' || r.status === 'interested').length;
  const stale = rows.filter((r) => r.status === 'sent' && r.quiet >= 7).length;
  const teams = new Map<string, { n: number; replied: number }>();
  for (const r of rows) {
    const t = teams.get(r.team) ?? { n: 0, replied: 0 };
    t.n++; if (r.status === 'replied' || r.status === 'interested') t.replied++;
    teams.set(r.team, t);
  }

  return (
    <>
      <PageHeader title="Outreach">
        Every team&apos;s threads with businesses. Open one to read the messages.
      </PageHeader>
      <Workspace
        sheet={
          <DataSheet
            storageKey="admin-outreach"
            csvName="outreach"
            defaultSort={{ key: 'last', dir: 'desc' }}
            columns={[
              { key: 'business', label: 'Business', sub: 'contact' },
              { key: 'team', label: 'Team', sub: 'sender' },
              { key: 'subject', label: 'Subject' },
              { key: 'status', label: 'Status', kind: 'badge' },
              { key: 'replies', label: 'Replies', kind: 'num' },
              { key: 'last', label: 'Last activity', kind: 'date' },
              { key: 'quiet', label: 'Days quiet', kind: 'num' },
            ]}
            rows={rows.map((r) => ({
              id: r.id,
              cells: { business: r.business, contact: r.contact ?? r.email, team: r.team, sender: r.sender,
                subject: r.subject, status: r.status, replies: r.replies, last: r.last, quiet: r.quiet },
              links: { subject: `/outreach/${r.id}` },
              tags: [r.status, ...(r.status === 'sent' && r.quiet >= 7 ? ['stale'] : [])],
              tone: r.status === 'replied' || r.status === 'interested' ? 'green'
                : r.status === 'sent' && r.quiet >= 7 ? 'amber' : r.status === 'bounced' ? 'red' : undefined,
            }))}
            chips={[
              { tag: 'stale', label: 'Quiet 7+ days' }, { tag: 'replied', label: 'Replied' },
              { tag: 'interested', label: 'Interested' }, { tag: 'sent', label: 'Sent' },
              { tag: 'draft', label: 'Draft' }, { tag: 'bounced', label: 'Bounced' },
            ]}
            empty="No team has logged outreach yet."
          />
        }
        summary={
          <>
            <div className="stats two">
              <Stat label="Threads" value={total} />
              <Stat label="Reply rate" value={pct(replied, total)} hint={`${replied} replied`} tone="green" />
              <Stat label="Gone quiet" value={stale} hint="sent, 7+ days, no reply" tone="amber" />
              <Stat label="Teams active" value={teams.size} tone="blue" />
            </div>
            <Card title="By status">
              <BarList total={total || 1} items={ENUMS.thread_status
                .map((s) => ({ label: s, n: rows.filter((r) => r.status === s).length }))
                .filter((i) => i.n > 0)} />
            </Card>
            <Card title="Reply rate by team">
              <BarList total={100} items={[...teams.entries()].sort((a, b) => a[0].localeCompare(b[0]))
                .map(([label, t]) => ({ label: `${label} (${t.replied}/${t.n})`, n: Math.round((t.replied / t.n) * 100), tone: 'green' as const }))} />
            </Card>
          </>
        }
      />
    </>
  );
}
