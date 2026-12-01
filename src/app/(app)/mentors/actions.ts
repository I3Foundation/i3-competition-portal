'use server';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { isDuplicate } from '@/lib/schema';
import { requireUser } from '@/lib/session';
import { flash } from '@/lib/flash';
import { after } from 'next/server';
import { notifyBooking } from '@/lib/booking-mail';

export async function book(formData: FormData) {
  const u = await requireUser();
  if (!u.team_id) flash('/mentors', 'err', 'Only teams can book.');
  const slotId = String(formData.get('slot_id'));
  const topic = String(formData.get('topic') ?? '').trim() || null;
  let bookingId = '';
  try {
    await withUser(u.id, async (c) => {
      bookingId = (await table(c, 'bookings').insert({ slot_id: slotId, team_id: u.team_id, booked_by: u.id, topic }))._id;
      await table(c, 'slots').update({ _id: slotId }, { $set: { status: 'booked' } });
    });
  } catch (e: unknown) {
    // Duplicate key on unique (slot_id): another team got there first.
    flash('/mentors', 'err', isDuplicate(e)
      ? 'That slot was just booked by another team. Pick another.'
      : 'Could not book that slot.');
  }
  // Emailed after the response, so a slow mail provider never delays the booking.
  after(() => notifyBooking(bookingId, 'confirmation'));
  flash('/mentors', 'msg', 'Booked. A confirmation is on its way to your team and the mentor.');
}
