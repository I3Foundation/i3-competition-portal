import Link from 'next/link';
import type { Document } from 'mongodb';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { innerJoin } from '@/lib/queries';
import { daysSince, toChar } from '@/lib/tz';
import { requireUser } from '@/lib/session';
import { PageHeader, Stat, StatusBadge } from '@/components/ui';

export const dynamic = 'force-dynamic';

type Row = {
  id: string; subject: string; status: string; business_name: string;
  business_email: string | null; sender: string; last: string;
  replies: number; days_quiet: number;
};

export default async function Outreach() {
  const user = await requireUser();

  const rows = await withUser(user.id, async (c) =>
    // No team filter in this query on purpose -- the outreach_threads policy
    // applies it. A student on another team running this exact pipeline gets
    // their own rows, never these.
    (await table(c, 'outreach_threads').aggregate<Document>([
      ...innerJoin('contacts', 'contact_id', 'ct'),
      ...innerJoin('organizations', 'ct.organization_id', 'o'),
      ...innerJoin('profiles', 'sender_id', 'p'),
      { $lookup: {
        from: 'messages', localField: '_id', foreignField: 'thread_id', as: 'replies',
        pipeline: [{ $match: { direction: 'inbound' } }, { $project: { _id: 1 } }],
      } },
      { $sort: { last_activity_at: -1 } },
    ])).map((t): Row => ({
      id: t._id, subject: t.subject, status: t.status, business_name: t.o.name,
      business_email: t.ct.email ?? null, sender: t.p.full_name,
      last: toChar(t.last_activity_at, 'Mon DD')!, replies: t.replies.length,
      days_quiet: daysSince(t.last_activity_at),
    })),
  );

  const stale = rows.filter((r) => r.status === 'sent' && r.days_quiet >= 7);

  return (
    <>
      <PageHeader title="Outreach" right={<Link className="btn" href="/businesses">Registry →</Link>}>
        {user.role === 'admin'
          ? 'All teams. Message contents are visible to admins only.'
          : `${user.team_name ?? 'your team'} only. Other teams cannot see these threads.`}
      </PageHeader>
      <div className="stats">
        <Stat label="Threads" value={rows.length} />
        <Stat label="Replied" value={rows.filter((r) => r.status === 'replied' || r.status === 'interested').length} tone="green" />
        <Stat label="Drafts" value={rows.filter((r) => r.status === 'draft').length} tone="primary" />
        <Stat label="Quiet 7+ days" value={stale.length} tone="amber" />
      </div>

      {stale.length > 0 && (
        <p className="flash bad">
          {stale.length} thread{stale.length > 1 ? 's have' : ' has'} been silent
          for a week or more. Consider following up or releasing the claim.
        </p>
      )}

      {rows.length === 0
        ? <p className="empty">No contact logged yet. Claim a business, then log your first contact.</p>
        : (
          <table>
            <thead>
              <tr><th>Business</th><th>Subject</th><th>Sent by</th>
                  <th>Status</th><th>Replies</th><th>Last activity</th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.business_name}<br /><span className="hint">{r.business_email}</span></td>
                  <td><Link href={r.status === 'draft' ? `/outreach/new?draft=${r.id}` : `/outreach/${r.id}`}>{r.subject}</Link></td>
                  <td>{r.sender}</td>
                  <td><StatusBadge status={r.status} /></td>
                  <td className="num">{r.replies}</td>
                  <td>{r.last}<br /><span className="hint">{r.days_quiet}d ago</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
    </>
  );
}
