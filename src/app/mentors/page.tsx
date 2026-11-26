import { redirect } from 'next/navigation';
import type { Document } from 'mongodb';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { isDuplicate } from '@/lib/schema';
import { innerJoin } from '@/lib/queries';
import { toChar } from '@/lib/tz';
import { currentUser } from '@/lib/session';

export const dynamic = 'force-dynamic';

type Mentor = { id: string; full_name: string; bio: string | null; expertise: string[] };
type Slot = { id: string; mentor_id: string; when: string; day: string; tz: string; taken: boolean };

export default async function Mentors(
  { searchParams }: { searchParams: Promise<{ msg?: string; err?: string }> },
) {
  const user = await currentUser();
  if (!user) redirect('/login');
  const { msg, err } = await searchParams;

  const { mentors, slots } = await withUser(user.id, async (c) => ({
    mentors: (await table(c, 'profiles').aggregate<Document>([
      { $match: { role: 'mentor' } },
      ...innerJoin('mentor_profiles', '_id', 'm'),
      { $sort: { full_name: 1 } },
    ])).map((p): Mentor => ({ id: p._id, full_name: p.full_name, bio: p.m.bio ?? null, expertise: p.m.expertise })),
    slots: (await table(c, 'slots').aggregate<Document>([
      { $match: { starts_at: { $gt: new Date(), $lt: new Date(Date.now() + 28 * 86400e3) } } },
      ...innerJoin('mentor_profiles', 'mentor_id', 'mp'),
      { $sort: { starts_at: 1 } },
    ])).map((sl): Slot => ({
      id: sl._id, mentor_id: sl.mentor_id,
      // Times are rendered in the mentor's own timezone. Formatting in the
      // server's zone (UTC in Docker) would show a 16:00 slot as 20:00.
      when: toChar(sl.starts_at, 'HH24:MI', sl.mp.timezone)!,
      day: toChar(sl.starts_at, 'Dy Mon DD', sl.mp.timezone)!,
      tz: sl.mp.timezone, taken: sl.status === 'booked',
    })),
  }));

  async function book(formData: FormData) {
    'use server';
    const u = await currentUser();
    if (!u?.team_id) redirect('/mentors?err=' + encodeURIComponent('Only teams can book.'));
    const slotId = String(formData.get('slot_id'));
    const topic = String(formData.get('topic') ?? '').trim() || null;
    try {
      await withUser(u.id, async (c) => {
        await table(c, 'bookings').insert({ slot_id: slotId, team_id: u.team_id, booked_by: u.id, topic });
        await table(c, 'slots').update({ _id: slotId }, { $set: { status: 'booked' } });
      });
    } catch (e: unknown) {
      // Duplicate key on unique (slot_id): another team got there first.
      redirect('/mentors?err=' + encodeURIComponent(
        isDuplicate(e)
          ? 'That slot was just booked by another team. Pick another.'
          : 'Could not book that slot.'));
    }
    redirect('/mentors?msg=' + encodeURIComponent('Booked. Check Our bookings for the link.'));
  }

  return (
    <>
      <h1>Mentors</h1>
      <p className="hint">Next 4 weeks. Booking a slot reserves it for your whole team.</p>
      {err && <p className="err">{err}</p>}
      {msg && <p className="hint"><strong>{msg}</strong></p>}

      {mentors.map((mt) => {
        const mine = slots.filter((s) => s.mentor_id === mt.id);
        const open = mine.filter((s) => !s.taken);
        return (
          <section key={mt.id}>
            <h2>{mt.full_name}</h2>
            <p className="hint">
              {mt.expertise.join(' · ')}{mt.bio ? ` — ${mt.bio}` : ''}
            </p>
            {open.length === 0
              ? <p className="empty">No open slots in the next 4 weeks.</p>
              : (
                <table>
                  <thead><tr><th>Day</th><th>Time</th><th>Topic (optional)</th><th /></tr></thead>
                  <tbody>
                    {open.map((s) => (
                      <tr key={s.id}>
                        <td>{s.day}</td>
                        <td>{s.when}<br /><span className="hint">{s.tz.split('/')[1]?.replace('_',' ')}</span></td>
                        <td>
                          <form className="inline" action={book} id={`f-${s.id}`}>
                            <input type="hidden" name="slot_id" value={s.id} />
                            <input name="topic" size={34} placeholder="What do you want help with?" />
                          </form>
                        </td>
                        <td>
                          {user.team_id
                            ? <button form={`f-${s.id}`}>Book</button>
                            : <span className="empty">no team</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            {mine.length > open.length && (
              <p className="hint">{mine.length - open.length} slot(s) already booked.</p>
            )}
          </section>
        );
      })}
    </>
  );
}
