import Link from 'next/link';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { requireUser } from '@/lib/session';
import { Card, PageHeader, Stat } from '@/components/ui';

export const dynamic = 'force-dynamic';

export default async function Home() {
  const user = await requireUser();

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

  const first = user.full_name.split(/\s+/)[0];

  return (
    <>
      <PageHeader title={`Welcome back, ${first}`}
        right={user.role === 'admin' ? <Link className="btn primary" href="/admin">Open admin workspace</Link> : undefined}>
        {stats.season ? `Season ${stats.season}` : 'No active season'} · signed in as {user.role}
        {user.team_name ? ` on ${user.team_name}` : ''}
      </PageHeader>

      {user.role === 'student' && !user.team_id && (
        <p className="flash bad">You are not on a team for the active season yet. An organiser needs to add you.</p>
      )}

      <div className="stats">
        <Stat label="Businesses in registry" value={stats.businesses} hint="open the registry" href="/businesses" />
        <Stat label="Unclaimed and available" value={stats.unclaimed} tone="amber" href="/businesses" />
        {user.role === 'student' && <>
          <Stat label="Businesses your team holds" value={stats.ourClaims} tone="blue" href="/businesses" />
          <Stat label="Your outreach threads" value={stats.ourThreads} tone="violet" href="/outreach" />
        </>}
        <Stat label="Open mentor slots" value={stats.openSlots} tone="green"
          href={user.role === 'mentor' ? '/availability' : '/mentors'} />
        <Stat label="Upcoming bookings" value={stats.ourBookings} tone="blue" href="/bookings" />
      </div>

      <div className="cards">
        {user.role === 'student' && <>
          <Card title="1 · Claim a business">
            <p style={{ margin: 0 }}>Pick an unclaimed business from the <Link href="/businesses">registry</Link>. Only one team can hold it at a time.</p>
          </Card>
          <Card title="2 · Reach out">
            <p style={{ margin: 0 }}>Write to the owner from a template, from the portal or your own email. Track replies in <Link href="/outreach">Outreach</Link>.</p>
          </Card>
          <Card title="3 · Get help">
            <p style={{ margin: 0 }}><Link href="/mentors">Book a mentor</Link> for office hours whenever your team is stuck.</p>
          </Card>
        </>}
        {user.role === 'mentor' && <>
          <Card title="Your hours">
            <p style={{ margin: 0 }}>Set weekly hours and publish slots on <Link href="/availability">My availability</Link>.</p>
          </Card>
          <Card title="Your sessions">
            <p style={{ margin: 0 }}>See who booked you, and their topic, on <Link href="/bookings">My bookings</Link>.</p>
          </Card>
        </>}
      </div>
    </>
  );
}
