import Link from 'next/link';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { ENUMS } from '@/lib/schema';
import { activeSeasonId, ADMIN_LINK_HOURS, suppressedIds } from '@/lib/system';
import { byEnumOrder, latestThread, peopleWithTeams } from '@/lib/queries';
import { needsFollowUp } from '@/lib/recruiting';
import { requireRole } from '@/lib/session';
import { Flash } from '@/components/Flash';
import { addPerson, addTeam, assign } from './actions';
import { SignInLinkButton } from './SignInLinkButton';

export const dynamic = 'force-dynamic';

type StatusRow = { status: string; n: number };
type Person = { id: string; full_name: string; email: string; role: string; team_name: string | null };

export default async function Admin(
  { searchParams }: { searchParams: Promise<{ msg?: string; err?: string }> },
) {
  const user = await requireRole('admin');
  const { msg, err } = await searchParams;

  const data = await withUser(user.id, async (c) => {
    const season = await activeSeasonId(c);
    const threads = table(c, 'outreach_threads');
    const teams = await Promise.all(
      (await table(c, 'teams').find({ season_id: season }, { sort: { name: 1 } })).map(async (t) => ({
        id: t._id, name: t.name, school: t.school,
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
    const unclaimed = await table(c, 'organizations').count({
      kind: 'business', _id: { $nin: claimed.map((r) => r.organization_id) },
    });

    const teachers = await table(c, 'contacts').aggregate<{ _id: string; t: { status: string; last_activity_at: Date } | null }>(
      [{ $match: { kind: 'teacher' } }, ...latestThread]);
    const blocked = await suppressedIds(c, teachers.map((r) => r._id));
    const repliedIds = await threads.find(
      { contact_id: { $in: teachers.map((r) => r._id) }, status: { $in: ['replied', 'interested'] } },
      { projection: { contact_id: 1 } });
    const weekAgo = Date.now() - 7 * 86400e3;
    const recruiting = {
      schools: await table(c, 'organizations').count({ kind: 'school' }),
      teachers: teachers.length,
      replied: new Set(repliedIds.map((r) => r.contact_id)).size,
      dead: teachers.filter((r) => blocked.has(r._id)).length,
      queue: teachers.filter((r) => needsFollowUp(r, blocked, weekAgo)).length,
    };

    const people = await table(c, 'profiles').aggregate<Person>(peopleWithTeams(false));
    return { teams, statuses, unclaimed, recruiting, people };
  });

  const unassigned = data.people.filter((p) => p.role === 'student' && !p.team_name);

  return (
    <>
      <h1>Admin</h1>
      <Flash msg={msg} err={err} />

      <h2>Team coverage</h2>
      <p className="hint">
        The number to watch early in a season is claims per team — a team at zero
        has not started outreach. {data.unclaimed} businesses are unclaimed.
      </p>
      <table>
        <thead>
          <tr><th>Team</th><th>Members</th><th>Claims</th><th>Threads</th>
              <th>Replies / interested</th><th>Mentor sessions</th></tr>
        </thead>
        <tbody>
          {data.teams.map((t) => (
            <tr key={t.id}>
              <td>{t.name}{t.school && <><br /><span className="hint">{t.school}</span></>}</td>
              <td className="num">{t.members}</td>
              <td className="num">{t.claims}</td>
              <td className="num">{t.threads}</td>
              <td className="num">{t.replies}</td>
              <td className="num">{t.bookings}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>Recruiting</h2>
      <p className="hint">
        Schools contacted to bring teams in. <Link href="/admin/recruiting">Open the recruiting tracker →</Link>
      </p>
      <table>
        <tbody>
          <tr><th>Schools in list</th><td className="num">{data.recruiting.schools}</td></tr>
          <tr><th>Teachers in list</th><td className="num">{data.recruiting.teachers}</td></tr>
          <tr><th>Replied</th><td className="num">{data.recruiting.replied}</td></tr>
          <tr><th>Can&apos;t contact (bad address or opted out)</th>
              <td className="num">{data.recruiting.dead}</td></tr>
          <tr><th>Waiting on follow-up (7d)</th><td className="num">{data.recruiting.queue}</td></tr>
        </tbody>
      </table>

      <h2>Team outreach by status</h2>
      <table>
        <thead><tr><th>Status</th><th>Threads</th></tr></thead>
        <tbody>
          {data.statuses.map((s) => (
            <tr key={s.status}><td>{s.status}</td><td className="num">{s.n}</td></tr>
          ))}
        </tbody>
      </table>

      <h2>People</h2>
      <p className="hint">
        Only people listed here can sign in. If someone&apos;s sign-in email
        isn&apos;t arriving, make them a link and send it directly.
      </p>
      <table>
        <thead><tr><th>Name</th><th>Role</th><th>Team</th><th /></tr></thead>
        <tbody>
          {data.people.map((p) => (
            <tr key={p.id}>
              <td>{p.full_name}<br /><span className="hint">{p.email}</span></td>
              <td>{p.role}</td>
              <td>{p.team_name ?? <span className="empty">unassigned</span>}</td>
              <td><SignInLinkButton profileId={p.id} hours={ADMIN_LINK_HOURS} /></td>
            </tr>
          ))}
        </tbody>
      </table>

      <form action={addPerson}>
        <fieldset>
          <legend>Add a person</legend>
          <div className="grid">
            <label>Full name*<br /><input name="full_name" required /></label>
            <label>Email*<br /><input name="email" type="email" required /></label>
            <label>Role<br />
              <select name="role" defaultValue="student">
                {ENUMS.user_role.map((r) => <option key={r} value={r}>{r}</option>)}
              </select></label>
          </div>
          <p className="hint">Students are put on a team separately, below.</p>
          <p><button>Add person</button></p>
        </fieldset>
      </form>

      {unassigned.length > 0 && (
        <form action={assign}>
          <fieldset>
            <legend>Assign a student to a team</legend>
            <select name="profile_id">
              {unassigned.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}
            </select>{' '}
            <select name="team_id">
              {data.teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>{' '}
            <button>Assign</button>
          </fieldset>
        </form>
      )}

      <form action={addTeam}>
        <fieldset>
          <legend>Add a team</legend>
          <div className="grid">
            <label>Name*<br /><input name="name" required /></label>
            <label>School<br /><input name="school" /></label>
            <label>Team email<br /><input name="team_email" type="email" /></label>
          </div>
          <p><button>Add team</button></p>
        </fieldset>
      </form>
    </>
  );
}
