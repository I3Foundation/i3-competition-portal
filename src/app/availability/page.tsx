import { redirect } from 'next/navigation';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { activeSeasonId, generateSlots } from '@/lib/system';
import { dateIn } from '@/lib/tz';
import { currentUser } from '@/lib/session';

export const dynamic = 'force-dynamic';

const DAYS = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];

type Rule = { id: string; weekday: number; start_time: string; end_time: string; slot_minutes: number };
type Exc = { id: string; on_date: string };

export default async function Availability(
  { searchParams }: { searchParams: Promise<{ msg?: string; err?: string }> },
) {
  const user = await currentUser();
  if (!user) redirect('/login');
  if (user.role !== 'mentor' && user.role !== 'admin') redirect('/');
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

  async function addRule(formData: FormData) {
    'use server';
    const u = await currentUser();
    if (!u) redirect('/login');
    const start = String(formData.get('start_time'));
    const end = String(formData.get('end_time'));
    if (end <= start) {
      redirect('/availability?err=' + encodeURIComponent('End time must be after start time.'));
    }
    await withUser(u.id, async (c) => table(c, 'availability_rules').insert({
      mentor_id: u.id, season_id: await activeSeasonId(c), weekday: Number(formData.get('weekday')),
      start_time: start, end_time: end, slot_minutes: Number(formData.get('slot_minutes')),
    }));
    redirect('/availability?msg=' + encodeURIComponent('Added. Generate slots to publish it.'));
  }

  async function removeRule(formData: FormData) {
    'use server';
    const u = await currentUser();
    if (!u) redirect('/login');
    await withUser(u.id, (c) =>
      table(c, 'availability_rules').remove({ _id: String(formData.get('id')) }));
    redirect('/availability?msg=' + encodeURIComponent(
      'Rule removed. Already-published slots stay until you delete them.'));
  }

  async function blockDate(formData: FormData) {
    'use server';
    const u = await currentUser();
    if (!u) redirect('/login');
    const date = String(formData.get('on_date'));
    await withUser(u.id, async (c) => {
      await table(c, 'availability_exceptions').insert({ mentor_id: u.id, on_date: date, is_blocked: true });
      // Pull any unbooked slots on that date. Booked ones are left alone --
      // cancelling on a team silently would be worse than the mentor seeing it.
      const tz = (await table(c, 'mentor_profiles').findOne({ _id: u.id }))?.timezone;
      if (!tz) return;
      const open = await table(c, 'slots').find({ mentor_id: u.id, status: 'open' });
      await table(c, 'slots').remove({
        _id: { $in: open.filter((sl) => dateIn(sl.starts_at, tz) === date).map((sl) => sl._id) },
      });
    });
    redirect('/availability?msg=' + encodeURIComponent(
      'Date blocked. Open slots removed; anything already booked is untouched.'));
  }

  async function setLink(formData: FormData) {
    'use server';
    const u = await currentUser();
    if (!u) redirect('/login');
    const link = String(formData.get('meeting_link') ?? '').trim() || null;
    await withUser(u.id, async (c) => {
      const profiles = table(c, 'mentor_profiles');
      if (await profiles.findOne({ _id: u.id })) {
        await profiles.update({ _id: u.id }, { $set: { meeting_link: link } });
      } else {
        await profiles.insert({ _id: u.id, meeting_link: link });
      }
      // Push the new link onto slots nobody has booked yet.
      await table(c, 'slots').update({ mentor_id: u.id, status: 'open' }, { $set: { meeting_link: link } });
    });
    redirect('/availability?msg=' + encodeURIComponent('Meeting link saved.'));
  }

  async function generate() {
    'use server';
    const u = await currentUser();
    if (!u) redirect('/login');
    const n = await withUser(u.id, (c) => generateSlots(c, u.id, 4));
    redirect('/availability?msg=' + encodeURIComponent(`Published ${n} new slot(s).`));
  }

  return (
    <>
      <h1>My availability</h1>
      <p className="hint">
        Set the hours you repeat each week, then publish them as bookable slots.
        {' '}{data.open} open slot(s) currently published.
      </p>
      {err && <p className="err">{err}</p>}
      {msg && <p className="hint"><strong>{msg}</strong></p>}

      <h2>Meeting link</h2>
      <p className="hint">
        Your own Zoom/Meet room. Attached to every slot you publish — no shared
        account pool to run out of.
      </p>
      <form action={setLink}>
        <input name="meeting_link" size={50} defaultValue={data.profile?.meeting_link ?? ''}
               placeholder="https://zoom.us/j/..." />{' '}
        <button>Save</button>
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
                    <button>Remove</button>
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
          <p><button>Add</button></p>
        </fieldset>
      </form>

      <h2>Publish slots</h2>
      <p className="hint">Creates bookable slots for the next 4 weeks. Safe to run repeatedly — existing slots are untouched.</p>
      <form action={generate}><button>Generate slots</button></form>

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
