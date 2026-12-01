import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { ENUMS } from '@/lib/schema';
import { ADMIN_LINK_HOURS } from '@/lib/system';
import { peopleWithTeams } from '@/lib/queries';
import { requireRole } from '@/lib/session';
import { Flash } from '@/components/Flash';
import { DataSheet } from '@/components/DataSheet';
import { Workspace } from '@/components/Workspace';
import { BarList, Card, PageHeader, Stat } from '@/components/ui';
import { addPerson } from '../actions';
import { SignInLinkButton } from '../SignInLinkButton';

export const dynamic = 'force-dynamic';

type Person = { id: string; full_name: string; email: string; role: string; team_name: string | null };

export default async function People(
  { searchParams }: { searchParams: Promise<{ msg?: string; err?: string }> },
) {
  const user = await requireRole('admin');
  const { msg, err } = await searchParams;

  const people = await withUser(user.id, (c) => table(c, 'profiles').aggregate<Person>(peopleWithTeams(false)));
  const count = (role: string) => people.filter((p) => p.role === role).length;
  const unassigned = people.filter((p) => p.role === 'student' && !p.team_name).length;

  return (
    <>
      <PageHeader title="People">
        Only people listed here can sign in. If someone&apos;s sign-in email isn&apos;t arriving,
        use <strong>Sign-in link</strong> and send it to them directly.
      </PageHeader>
      <Flash msg={msg} err={err} />
      <Workspace
        sheet={
          <DataSheet
            storageKey="people"
            csvName="people"
            columns={[
              { key: 'name', label: 'Name', sub: 'email' },
              { key: 'role', label: 'Role', kind: 'badge' },
              { key: 'team', label: 'Team' },
            ]}
            rows={people.map((p) => ({
              id: p.id,
              cells: { name: p.full_name, email: p.email, role: p.role,
                team: p.team_name ?? (p.role === 'student' ? 'unassigned' : null) },
              tags: [p.role, ...(p.role === 'student' && !p.team_name ? ['unassigned'] : [])],
              tone: p.role === 'student' && !p.team_name ? 'amber' : undefined,
              actions: <SignInLinkButton profileId={p.id} hours={ADMIN_LINK_HOURS} />,
            }))}
            chips={[
              { tag: 'student', label: 'Students' }, { tag: 'mentor', label: 'Mentors' },
              { tag: 'admin', label: 'Admins' }, { tag: 'unassigned', label: 'No team' },
            ]}
          />
        }
        summary={
          <>
            <div className="stats two">
              <Stat label="People" value={people.length} />
              <Stat label="Students without a team" value={unassigned} tone={unassigned ? 'amber' : 'green'}
                href={unassigned ? '/admin/teams' : undefined} hint={unassigned ? 'assign on Teams' : undefined} />
            </div>
            <Card title="By role">
              <BarList items={ENUMS.user_role.map((r) => ({ label: r, n: count(r) }))} total={people.length || 1} />
            </Card>
            <form action={addPerson}>
              <fieldset>
                <legend>Add a person</legend>
                <div className="stack">
                  <label>Full name*<input name="full_name" required /></label>
                  <label>Email*<input name="email" type="email" required /></label>
                  <label>Role
                    <select name="role" defaultValue="student">
                      {ENUMS.user_role.map((r) => <option key={r} value={r}>{r}</option>)}
                    </select>
                  </label>
                  <p className="hint" style={{ margin: 0 }}>Students are put on a team separately, on the Teams tab.</p>
                  <button className="primary">Add person</button>
                </div>
              </fieldset>
            </form>
          </>
        }
      />
    </>
  );
}
