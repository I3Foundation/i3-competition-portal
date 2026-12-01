import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { activeSeasonId } from '@/lib/system';
import { peopleWithTeams } from '@/lib/queries';
import { requireRole } from '@/lib/session';
import { Flash } from '@/components/Flash';
import { DataSheet } from '@/components/DataSheet';
import { Workspace } from '@/components/Workspace';
import { BarList, Card, PageHeader, Stat } from '@/components/ui';
import { addTeam, assign, editTeam } from '../actions';

export const dynamic = 'force-dynamic';

type Person = { id: string; full_name: string; role: string; team_name: string | null };

export default async function Teams(
  { searchParams }: { searchParams: Promise<{ msg?: string; err?: string }> },
) {
  const user = await requireRole('admin');
  const { msg, err } = await searchParams;

  const data = await withUser(user.id, async (c) => {
    const season = await activeSeasonId(c);
    const threads = table(c, 'outreach_threads');
    const teams = await Promise.all(
      (await table(c, 'teams').find({ season_id: season }, { sort: { name: 1 } })).map(async (t) => ({
        id: t._id as string, name: t.name as string, school: t.school ?? null, team_email: t.team_email ?? null,
        members: await table(c, 'team_members').count({ team_id: t._id }),
        claims: await table(c, 'claims').count({ team_id: t._id, status: 'active' }),
        threads: await threads.count({ team_id: t._id }),
        replies: await threads.count({ team_id: t._id, status: { $in: ['replied', 'interested'] } }),
        bookings: await table(c, 'bookings').count({ team_id: t._id, cancelled_at: null }),
      })));
    const people = await table(c, 'profiles').aggregate<Person>(peopleWithTeams(false));
    return { teams, unassigned: people.filter((p) => p.role === 'student' && !p.team_name) };
  });

  const students = data.teams.reduce((n, t) => n + t.members, 0);

  return (
    <>
      <PageHeader title="Teams">
        This season&apos;s teams. Click a School or Team email cell to edit it.
      </PageHeader>
      <Flash msg={msg} err={err} />
      <Workspace
        sheet={
          <DataSheet
            storageKey="teams"
            csvName="teams"
            defaultSort={{ key: 'name', dir: 'asc' }}
            columns={[
              { key: 'name', label: 'Team' },
              { key: 'school', label: 'School', edit: editTeam },
              { key: 'team_email', label: 'Team email', edit: editTeam },
              { key: 'members', label: 'Members', kind: 'num' },
              { key: 'claims', label: 'Claims', kind: 'num' },
              { key: 'threads', label: 'Threads', kind: 'num' },
              { key: 'replies', label: 'Replies', kind: 'num' },
              { key: 'bookings', label: 'Sessions', kind: 'num' },
            ]}
            rows={data.teams.map((t) => ({
              id: t.id,
              cells: { name: t.name, school: t.school, team_email: t.team_email, members: t.members,
                claims: t.claims, threads: t.threads, replies: t.replies, bookings: t.bookings },
              tags: [t.members === 0 ? 'empty' : t.claims === 0 ? 'idle' : 'active'],
              tone: t.members === 0 ? 'red' : t.claims === 0 ? 'amber' : undefined,
            }))}
            chips={[
              { tag: 'active', label: 'Has claims' }, { tag: 'idle', label: 'No claims' }, { tag: 'empty', label: 'No members' },
            ]}
            empty="No teams this season yet. Add one on the right."
          />
        }
        summary={
          <>
            <div className="stats two">
              <Stat label="Teams" value={data.teams.length} />
              <Stat label="Students placed" value={students}
                hint={data.unassigned.length ? `${data.unassigned.length} waiting for a team` : 'everyone placed'}
                tone={data.unassigned.length ? 'amber' : 'green'} />
            </div>
            <Card title="Claims per team">
              <BarList items={data.teams.map((t) => ({ label: t.name, n: t.claims, tone: 'primary' as const }))} />
            </Card>

            {data.unassigned.length > 0 && (
              <form action={assign}>
                <fieldset>
                  <legend>Assign a student to a team</legend>
                  <div className="stack">
                    <label>Student
                      <select name="profile_id">
                        {data.unassigned.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}
                      </select>
                    </label>
                    <label>Team
                      <select name="team_id">
                        {data.teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                      </select>
                    </label>
                    <button className="primary">Assign</button>
                  </div>
                </fieldset>
              </form>
            )}

            <form action={addTeam}>
              <fieldset>
                <legend>Add a team</legend>
                <div className="stack">
                  <label>Name*<input name="name" required /></label>
                  <label>School<input name="school" /></label>
                  <label>Team email<input name="team_email" type="email" /></label>
                  <button className="primary">Add team</button>
                </div>
              </fieldset>
            </form>
          </>
        }
      />
    </>
  );
}
