import type { Document } from 'mongodb';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { ENUMS } from '@/lib/schema';
import { activeSeasonId, suppressedIds } from '@/lib/system';
import { byEnumOrder, latestThread } from '@/lib/queries';
import { needsFollowUp } from '@/lib/recruiting';
import { requireRole } from '@/lib/session';
import { Flash } from '@/components/Flash';
import { DataSheet } from '@/components/DataSheet';
import { Workspace } from '@/components/Workspace';
import { BarList, Card, PageHeader, Stat, pct } from '@/components/ui';

export const dynamic = 'force-dynamic';

type StatusRow = { status: string; n: number };

export default async function Admin(
  { searchParams }: { searchParams: Promise<{ msg?: string; err?: string }> },
) {
  const user = await requireRole('admin');
  const { msg, err } = await searchParams;

  const data = await withUser(user.id, async (c) => {
    const season = await activeSeasonId(c);
    const seasonName = (await table(c, 'seasons').findOne({ _id: season ?? '' }))?.name ?? null;
    const threads = table(c, 'outreach_threads');
    const teams = await Promise.all(
      (await table(c, 'teams').find({ season_id: season }, { sort: { name: 1 } })).map(async (t) => ({
        id: t._id, name: t.name, school: t.school ?? null,
        members: await table(c, 'team_members').count({ team_id: t._id }),
        claims: await table(c, 'claims').count({ team_id: t._id, status: 'active' }),
        threads: await threads.count({ team_id: t._id }),
        replies: await threads.count({ team_id: t._id, status: { $in: ['replied', 'interested'] } }),
        bookings: await table(c, 'bookings').count({ team_id: t._id, cancelled_at: null }),
      })));

    const statuses = byEnumOrder(
      await threads.aggregate<StatusRow>([
        { $match: { team_id: { $ne: null } } },
        { $group: { _id: '$status', n: { $sum: 1 } } },
        { $project: { _id: 0, status: '$_id', n: 1 } },
      ]), ENUMS.thread_status, (r) => r.status);

    const claimed = await table(c, 'claims').find({ status: 'active' }, { projection: { organization_id: 1 } });
    const businesses = await table(c, 'organizations').count({ kind: 'business' });
    const unclaimed = await table(c, 'organizations').count({
      kind: 'business', _id: { $nin: claimed.map((r) => r.organization_id) },
    });

    const teachers = await table(c, 'contacts').aggregate<Document & { _id: string }>(
      [{ $match: { kind: 'teacher' } }, ...latestThread]);
    const blocked = await suppressedIds(c, teachers.map((r) => r._id));
    const weekAgo = Date.now() - 7 * 86400e3;
    const recruiting = {
      schools: await table(c, 'organizations').count({ kind: 'school' }),
      teachers: teachers.length,
      contacted: teachers.filter((r) => r.t && r.t.status !== 'draft').length,
      replied: teachers.filter((r) => ['replied', 'interested'].includes(r.t?.status)).length,
      queue: teachers.filter((r) => needsFollowUp(r, blocked, weekAgo)).length,
    };

    const students = await table(c, 'profiles').count({ role: 'student' });
    const placed = await table(c, 'team_members').count({ season_id: season });
    const upcoming = await table(c, 'slots').find(
      { starts_at: { $gt: new Date() }, status: 'booked' }, { projection: { _id: 1 } });

    return {
      seasonName, teams, statuses, businesses, unclaimed, recruiting, students,
      unassigned: Math.max(0, students - placed), upcomingSessions: upcoming.length,
    };
  });

  const teamThreads = data.statuses.reduce((n, s) => n + s.n, 0);
  const idle = data.teams.filter((t) => t.claims === 0 && t.threads === 0).length;

  return (
    <>
      <PageHeader title="Overview">
        {data.seasonName ? `Season ${data.seasonName}. ` : 'No active season. '}
        The number to watch early in a season is claims per team: a team at zero has not started outreach.
      </PageHeader>
      <Flash msg={msg} err={err} />

      <Workspace
        sheet={
          <DataSheet
            storageKey="overview"
            csvName="team-coverage"
            defaultSort={{ key: 'name', dir: 'asc' }}
            columns={[
              { key: 'name', label: 'Team', sub: 'school' },
              { key: 'members', label: 'Members', kind: 'num' },
              { key: 'claims', label: 'Claims', kind: 'num' },
              { key: 'threads', label: 'Threads', kind: 'num' },
              { key: 'replies', label: 'Replies', kind: 'num' },
              { key: 'rate', label: 'Reply rate %', kind: 'num' },
              { key: 'bookings', label: 'Mentor sessions', kind: 'num' },
            ]}
            rows={data.teams.map((t) => ({
              id: t.id,
              cells: {
                name: t.name, school: t.school, members: t.members, claims: t.claims, threads: t.threads,
                replies: t.replies, rate: t.threads ? Math.round((t.replies / t.threads) * 100) : null,
                bookings: t.bookings,
              },
              tags: [t.claims === 0 && t.threads === 0 ? 'idle' : 'active'],
              tone: t.claims === 0 && t.threads === 0 ? 'amber' : t.replies > 0 ? 'green' : undefined,
            }))}
            chips={[{ tag: 'idle', label: 'Not started' }, { tag: 'active', label: 'Active' }]}
            empty="No teams this season yet. Add one on the Teams tab."
          />
        }
        summary={
          <>
            <div className="stats two">
              <Stat label="Teams" value={data.teams.length} hint={`${idle} not started`} href="/admin/teams" />
              <Stat label="Students" value={data.students}
                hint={data.unassigned ? `${data.unassigned} not on a team` : 'all placed'}
                tone={data.unassigned ? 'amber' : 'green'} href="/admin/people" />
              <Stat label="Businesses" value={data.businesses} hint={`${data.unclaimed} unclaimed`}
                tone="blue" href="/admin/businesses" />
              <Stat label="Team threads" value={teamThreads} tone="violet" href="/admin/outreach" />
              <Stat label="Teachers" value={data.recruiting.teachers}
                hint={`${data.recruiting.schools} schools`} href="/admin/recruiting" />
              <Stat label="Teacher replies" value={pct(data.recruiting.replied, data.recruiting.contacted)}
                hint={`${data.recruiting.replied} of ${data.recruiting.contacted} contacted`} tone="green" />
              <Stat label="Follow-ups due" value={data.recruiting.queue} hint="quiet 7+ days or never"
                tone="amber" href="/admin/recruiting?view=followup" />
              <Stat label="Upcoming sessions" value={data.upcomingSessions} tone="blue" href="/admin/mentors" />
            </div>
            <Card title="Team outreach by status">
              <BarList items={data.statuses.map((s) => ({ label: s.status, n: s.n }))} total={teamThreads || 1} />
            </Card>
          </>
        }
      />
    </>
  );
}
