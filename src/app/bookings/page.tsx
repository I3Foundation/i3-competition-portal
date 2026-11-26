import { redirect } from 'next/navigation';
import type { Document } from 'mongodb';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { innerJoin } from '@/lib/queries';
import { toChar } from '@/lib/tz';
import { currentUser } from '@/lib/session';

export const dynamic = 'force-dynamic';

type Row = {
  id: string; when: string; tz: string; mentor: string; team: string;
  topic: string | null; link: string | null; booked_by: string; past: boolean;
};

export default async function Bookings() {
  const user = await currentUser();
  if (!user) redirect('/login');

  // The bookings policy scopes this: a team sees its own, a mentor sees
  // bookings on their slots.
  const rows = await withUser(user.id, async (c) =>
    (await table(c, 'bookings').aggregate<Document>([
      { $match: { cancelled_at: null } },
      ...innerJoin('slots', 'slot_id', 's'),
      ...innerJoin('profiles', 's.mentor_id', 'mp'),
      ...innerJoin('mentor_profiles', 's.mentor_id', 'mtz'),
      ...innerJoin('teams', 'team_id', 't'),
      ...innerJoin('profiles', 'booked_by', 'bp'),
      { $sort: { 's.starts_at': 1 } },
    ])).map((r): Row => ({
      id: r._id,
      // Rendered in the mentor's timezone -- see the note in /mentors.
      when: toChar(r.s.starts_at, 'Dy Mon DD, HH24:MI', r.mtz.timezone)!,
      tz: r.mtz.timezone, mentor: r.mp.full_name, team: r.t.name, topic: r.topic ?? null,
      link: r.s.meeting_link ?? null, booked_by: r.bp.full_name,
      past: r.s.starts_at.getTime() < Date.now(),
    })),
  );

  async function cancel(formData: FormData) {
    'use server';
    const u = await currentUser();
    if (!u) redirect('/login');
    const id = String(formData.get('id'));
    await withUser(u.id, async (c) => {
      const [booking] = await table(c, 'bookings').update({ _id: id }, { $set: { cancelled_at: new Date() } });
      if (booking) await table(c, 'slots').update({ _id: booking.slot_id }, { $set: { status: 'open' } });
    });
    redirect('/bookings');
  }

  const upcoming = rows.filter((r) => !r.past);
  const past = rows.filter((r) => r.past);

  return (
    <>
      <h1>Bookings</h1>
      <p className="hint">
        {user.role === 'mentor' ? 'Sessions booked with you.' : 'Sessions your team has booked.'}
      </p>

      <h2>Upcoming</h2>
      {upcoming.length === 0 ? <p className="empty">Nothing booked.</p> : (
        <table>
          <thead><tr><th>When</th><th>Mentor</th><th>Team</th><th>Topic</th><th>Link</th><th /></tr></thead>
          <tbody>
            {upcoming.map((r) => (
              <tr key={r.id}>
                <td>{r.when}<br /><span className="hint">{r.tz.split('/')[1]?.replace('_',' ')}</span></td>
                <td>{r.mentor}</td>
                <td>{r.team}<br /><span className="hint">booked by {r.booked_by}</span></td>
                <td>{r.topic ?? <span className="empty">—</span>}</td>
                <td>{r.link ? <a href={r.link}>join</a> : <span className="empty">none set</span>}</td>
                <td>
                  <form className="inline" action={cancel}>
                    <input type="hidden" name="id" value={r.id} />
                    <button>Cancel</button>
                  </form>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {past.length > 0 && <>
        <h2>Past</h2>
        <table>
          <thead><tr><th>When</th><th>Mentor</th><th>Team</th><th>Topic</th></tr></thead>
          <tbody>
            {past.map((r) => (
              <tr key={r.id}><td>{r.when}</td><td>{r.mentor}</td>
                  <td>{r.team}</td><td>{r.topic ?? '—'}</td></tr>
            ))}
          </tbody>
        </table>
      </>}
    </>
  );
}
