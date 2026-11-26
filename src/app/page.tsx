import Link from 'next/link';
import { redirect } from 'next/navigation';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { currentUser } from '@/lib/session';

export const dynamic = 'force-dynamic';

export default async function Home() {
  const user = await currentUser();
  if (!user) redirect('/login');

  const stats = await withUser(user.id, async (c) => {
    const now = new Date();
    const claimedOrgs = await table(c, 'claims').find({ status: 'active' }, { projection: { organization_id: 1 } });
    const upcomingSlots = await table(c, 'slots').find({ starts_at: { $gt: now } }, { projection: { _id: 1 } });
    return {
      season: (await table(c, 'seasons').findOne({ is_active: true }))?.name,
      businesses: await table(c, 'organizations').count({ kind: 'business' }),
      unclaimed: await table(c, 'organizations').count({
        kind: 'business', _id: { $nin: claimedOrgs.map((r) => r.organization_id) },
      }),
      ourClaims: user.team_id
        ? await table(c, 'claims').count({ team_id: user.team_id, status: 'active' })
        : 0,
      ourThreads: await table(c, 'outreach_threads').count(),
      openSlots: await table(c, 'slots').count({ status: 'open', starts_at: { $gt: now } }),
      ourBookings: await table(c, 'bookings').count({
        cancelled_at: null, slot_id: { $in: upcomingSlots.map((r) => r._id) },
      }),
    };
  });

  return (
    <>
      <h1>{user.full_name}</h1>
      <p className="hint">{stats.season ?? 'No active season'} · signed in as {user.role}
        {user.team_name ? ` on ${user.team_name}` : ''}</p>

      {user.role === 'student' && !user.team_id && (
        <p className="err">You are not on a team for the active season. An admin needs to add you.</p>
      )}

      <h2>At a glance</h2>
      <table>
        <tbody>
          <tr><th>Businesses in registry</th><td className="num">{stats.businesses}</td>
              <td><Link href="/businesses">open registry</Link></td></tr>
          <tr><th>Unclaimed and available</th><td className="num">{stats.unclaimed}</td><td /></tr>
          {user.role === 'student' && <>
            <tr><th>Businesses your team holds</th><td className="num">{stats.ourClaims}</td><td /></tr>
            <tr><th>Your outreach threads</th><td className="num">{stats.ourThreads}</td>
                <td><Link href="/outreach">open outreach</Link></td></tr>
          </>}
          <tr><th>Open mentor slots</th><td className="num">{stats.openSlots}</td>
              <td><Link href="/mentors">book a mentor</Link></td></tr>
          <tr><th>Upcoming bookings you can see</th><td className="num">{stats.ourBookings}</td>
              <td><Link href="/bookings">open bookings</Link></td></tr>
        </tbody>
      </table>
      <p className="hint">
        Every number above is filtered by the access policies in src/lib/authz.ts,
        not by this page. Sign in as another team to confirm the outreach counts change.
      </p>
    </>
  );
}
