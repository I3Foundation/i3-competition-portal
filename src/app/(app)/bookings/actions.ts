'use server';
import { redirect } from 'next/navigation';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { requireUser } from '@/lib/session';

export async function cancel(formData: FormData) {
  const u = await requireUser();
  const id = String(formData.get('id'));
  await withUser(u.id, async (c) => {
    const [booking] = await table(c, 'bookings').update({ _id: id }, { $set: { cancelled_at: new Date() } });
    if (booking) await table(c, 'slots').update({ _id: booking.slot_id }, { $set: { status: 'open' } });
  });
  redirect('/bookings');
}
