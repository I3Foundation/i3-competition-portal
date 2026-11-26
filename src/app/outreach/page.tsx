import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { Document } from 'mongodb';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { innerJoin } from '@/lib/queries';
import { daysSince, toChar } from '@/lib/tz';
import { currentUser } from '@/lib/session';

export const dynamic = 'force-dynamic';

type Row = {
  id: string; subject: string; status: string; business_name: string;
  business_email: string | null; sender: string; last: string;
  replies: number; days_quiet: number;
};

export default async function Outreach() {
  const user = await currentUser();
  if (!user) redirect('/login');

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
      <h1>Outreach</h1>
      <p className="hint">
        {user.role === 'admin'
          ? 'All teams. Message contents are visible to admins only.'
          : `${user.team_name ?? 'your team'} only — other teams cannot see these threads.`}
      </p>

      {stale.length > 0 && (
        <p className="err">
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
                  <td><Link href={`/outreach/${r.id}`}>{r.subject}</Link></td>
                  <td>{r.sender}</td>
                  <td>{r.status}</td>
                  <td className="num">{r.replies}</td>
                  <td>{r.last}<br /><span className="hint">{r.days_quiet}d ago</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      <p><Link href="/businesses">Registry →</Link></p>
    </>
  );
}
