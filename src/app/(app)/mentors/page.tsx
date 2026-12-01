import type { Document } from 'mongodb';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { innerJoin } from '@/lib/queries';
import { toChar } from '@/lib/tz';
import { requireUser } from '@/lib/session';
import { Flash } from '@/components/Flash';
import { Badge, PageHeader } from '@/components/ui';
import { book } from './actions';

export const dynamic = 'force-dynamic';

type Mentor = { id: string; full_name: string; bio: string | null; expertise: string[] };
type Slot = { id: string; mentor_id: string; when: string; day: string; tz: string; taken: boolean };

export default async function Mentors(
  { searchParams }: { searchParams: Promise<{ msg?: string; err?: string }> },
) {
  const user = await requireUser();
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

  return (
    <>
      <PageHeader title="Book a mentor">Next 4 weeks. Booking a slot reserves it for your whole team.</PageHeader>
      <Flash msg={msg} err={err} />

      {mentors.map((mt) => {
        const mine = slots.filter((s) => s.mentor_id === mt.id);
        const open = mine.filter((s) => !s.taken);
        return (
          <section key={mt.id} className="card" style={{ marginBottom: '1rem' }}>
            <div className="row">
              <span className="avatar" aria-hidden>{mt.full_name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('')}</span>
              <h2 style={{ margin: 0 }}>{mt.full_name}</h2>
              <span className="spacer" />
              <Badge tone={open.length ? 'green' : 'slate'}>{open.length} open</Badge>
            </div>
            <p className="hint">
              {mt.expertise.map((x) => <span key={x} className="badge tone-violet" style={{ marginRight: '.3rem' }}>{x}</span>)}
              {mt.bio ? ` ${mt.bio}` : ''}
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
                            <input name="topic" placeholder="What do you want help with?" style={{ width: '100%' }} />
                          </form>
                        </td>
                        <td>
                          {user.team_id
                            ? <button className="primary sm" form={`f-${s.id}`}>Book</button>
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
