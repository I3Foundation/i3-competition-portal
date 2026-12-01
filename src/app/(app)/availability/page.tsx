import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { requireRole } from '@/lib/session';
import { Flash } from '@/components/Flash';
import { addRule, blockDate, generate, removeRule, setLink } from './actions';

export const dynamic = 'force-dynamic';

const DAYS = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];

type Rule = { id: string; weekday: number; start_time: string; end_time: string; slot_minutes: number };
type Exc = { id: string; on_date: string };

export default async function Availability(
  { searchParams }: { searchParams: Promise<{ msg?: string; err?: string }> },
) {
  const user = await requireRole('mentor', 'admin');
  const { msg, err } = await searchParams;

  const data = await withUser(user.id, async (c) => ({
    profile: await table<{ _id: string; meeting_link: string | null; timezone: string }>(c, 'mentor_profiles')
      .findOne({ _id: user.id }),
    rules: (await table(c, 'availability_rules').find(
      { mentor_id: user.id }, { sort: { weekday: 1, start_time: 1 } }))
      .map((r): Rule => ({ id: r._id, weekday: r.weekday, start_time: r.start_time,
                           end_time: r.end_time, slot_minutes: r.slot_minutes })),
    excs: (await table(c, 'availability_exceptions').find(
      { mentor_id: user.id, is_blocked: true, on_date: { $gte: new Date().toISOString().slice(0, 10) } },
      { sort: { on_date: 1 } })).map((e): Exc => ({ id: e._id, on_date: e.on_date })),
    open: await table(c, 'slots').count({ mentor_id: user.id, status: 'open', starts_at: { $gt: new Date() } }),
  }));

  return (
    <>
      <h1>My availability</h1>
      <p className="hint">
        Set the hours you repeat each week, then publish them as bookable slots.
        {' '}{data.open} open slot(s) currently published.
      </p>
      <Flash msg={msg} err={err} />

      <h2>Meeting link</h2>
      <p className="hint">
        Your own Zoom/Meet room. Attached to every slot you publish — no shared
        account pool to run out of.
      </p>
      <form action={setLink}>
        <input name="meeting_link" size={50} defaultValue={data.profile?.meeting_link ?? ''}
               placeholder="https://zoom.us/j/..." />{' '}
        <button className="primary">Save</button>
      </form>

      <h2>Weekly hours</h2>
      {data.rules.length === 0 ? <p className="empty">No hours set.</p> : (
        <table>
          <thead><tr><th>Day</th><th>From</th><th>To</th><th>Slot length</th><th /></tr></thead>
          <tbody>
            {data.rules.map((r) => (
              <tr key={r.id}>
                <td>{DAYS[r.weekday]}</td><td>{r.start_time}</td><td>{r.end_time}</td>
                <td>{r.slot_minutes} min</td>
                <td>
                  <form className="inline" action={removeRule}>
                    <input type="hidden" name="id" value={r.id} />
                    <button className="danger sm">Remove</button>
                  </form>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <form action={addRule}>
        <fieldset>
          <legend>Add weekly hours</legend>
          <div className="grid">
            <label>Day<br />
              <select name="weekday" defaultValue="2">
                {DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
              </select></label>
            <label>From<br /><input name="start_time" type="time" defaultValue="16:00" required /></label>
            <label>To<br /><input name="end_time" type="time" defaultValue="18:00" required /></label>
            <label>Slot length<br />
              <select name="slot_minutes" defaultValue="30">
                <option value="30">30 min</option><option value="60">60 min</option>
              </select></label>
          </div>
          <p><button className="primary">Add</button></p>
        </fieldset>
      </form>

      <h2>Publish slots</h2>
      <p className="hint">Creates bookable slots for the next 4 weeks. Safe to run repeatedly — existing slots are untouched.</p>
      <form action={generate}><button className="primary">Generate slots</button></form>

      <h2>Days off</h2>
      {data.excs.length > 0 && (
        <ul className="plain">{data.excs.map((e) => <li key={e.id}>{e.on_date}</li>)}</ul>
      )}
      <form action={blockDate}>
        <input name="on_date" type="date" required />{' '}
        <button>Block this date</button>
      </form>
    </>
  );
}
