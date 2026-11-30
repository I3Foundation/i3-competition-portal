'use server';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { activeSeasonId, generateSlots } from '@/lib/system';
import { dateIn } from '@/lib/tz';
import { requireRole } from '@/lib/session';
import { flash } from '@/lib/flash';

const PAGE = '/availability';
const mentor = () => requireRole('mentor', 'admin');

export async function addRule(formData: FormData) {
  const u = await mentor();
  const start = String(formData.get('start_time'));
  const end = String(formData.get('end_time'));
  if (end <= start) flash(PAGE, 'err', 'End time must be after start time.');
  await withUser(u.id, async (c) => table(c, 'availability_rules').insert({
    mentor_id: u.id, season_id: await activeSeasonId(c), weekday: Number(formData.get('weekday')),
    start_time: start, end_time: end, slot_minutes: Number(formData.get('slot_minutes')),
  }));
  flash(PAGE, 'msg', 'Added. Generate slots to publish it.');
}

export async function removeRule(formData: FormData) {
  const u = await mentor();
  await withUser(u.id, (c) =>
    table(c, 'availability_rules').remove({ _id: String(formData.get('id')) }));
  flash(PAGE, 'msg', 'Rule removed. Already-published slots stay until you delete them.');
}

export async function blockDate(formData: FormData) {
  const u = await mentor();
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
  flash(PAGE, 'msg', 'Date blocked. Open slots removed; anything already booked is untouched.');
}

export async function setLink(formData: FormData) {
  const u = await mentor();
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
  flash(PAGE, 'msg', 'Meeting link saved.');
}

export async function generate() {
  const u = await mentor();
  const n = await withUser(u.id, (c) => generateSlots(c, u.id, 4));
  flash(PAGE, 'msg', `Published ${n} new slot(s).`);
}
