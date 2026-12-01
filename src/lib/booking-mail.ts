import 'server-only';
import { withUser } from './db';
import { bookingMail, bookingsStartingBetween, claimNotification, type BookingMail } from './system';
import { appUrl, sendPortalMail } from './mail';
import { toChar } from './tz';

export type BookingMailKind = 'confirmation' | 'cancellation' | 'reminder';

const when = (m: BookingMail) =>
  `${toChar(m.startsAt, 'Dy Mon DD, HH24:MI', m.timezone)} (${m.timezone.replace(/_/g, ' ')})`;

/** Subject and body for each kind of booking email. Pure, so it can be tested. */
export function bookingMessage(kind: BookingMailKind, m: BookingMail, audience: 'team' | 'mentor') {
  const who = audience === 'team' ? m.mentorName : m.teamName;
  const link = m.meetingLink ? `Meeting link: ${m.meetingLink}` : 'The mentor will share a meeting link.';
  const topic = m.topic ? `Topic: ${m.topic}` : null;
  const bookings = `${appUrl()}/bookings`;
  switch (kind) {
    case 'confirmation':
      return {
        subject: `Booked: mentor session with ${who}, ${when(m)}`,
        text: [`Your mentor session is booked.`, '', `With: ${who}`, `When: ${when(m)}`, topic, link, '',
          `See or cancel it at ${bookings}`].filter((l) => l !== null).join('\n'),
      };
    case 'cancellation':
      return {
        subject: `Cancelled: mentor session with ${who}, ${when(m)}`,
        text: [`This mentor session has been cancelled and the slot is open again.`, '', `With: ${who}`,
          `When: ${when(m)}`, '', `Book another at ${appUrl()}/mentors`].join('\n'),
      };
    case 'reminder':
      return {
        subject: `Reminder: mentor session with ${who}, ${when(m)}`,
        text: [`A reminder that you have a mentor session coming up.`, '', `With: ${who}`, `When: ${when(m)}`,
          topic, link, '', `Details at ${bookings}`].filter((l) => l !== null).join('\n'),
      };
  }
}

/**
 * Emails both sides of a booking, at most once per booking and kind. A send
 * failure is logged, never thrown: the booking itself has already happened.
 */
export async function notifyBooking(bookingId: string, kind: BookingMailKind): Promise<boolean> {
  try {
    // Claimed first, in its own transaction. A duplicate key means it was
    // already sent (or another run is sending it right now).
    try {
      await withUser(null, (c) => claimNotification(c, bookingId, kind));
    } catch (e) {
      if ((e as { code?: number }).code === 11000) return false;
      throw e;
    }
    const m = await withUser(null, (c) => bookingMail(c, bookingId));
    if (!m) return false;
    const team = bookingMessage(kind, m, 'team');
    const mentor = bookingMessage(kind, m, 'mentor');
    const results = await Promise.all([
      ...m.teamEmails.map((to) => sendPortalMail({ to, ...team })),
      sendPortalMail({ to: m.mentorEmail, ...mentor }),
    ]);
    for (const r of results) if (!r.ok) console.error(`[booking-mail] ${kind} for ${bookingId} failed`, r.error);
    return true;
  } catch (e) {
    console.error(`[booking-mail] ${kind} for ${bookingId} failed`, e);
    return false;
  }
}

/** Sends reminders for sessions starting in the next `hours`. Returns how many bookings were reminded. */
export async function sendDueReminders(hours = 26, now = new Date()): Promise<number> {
  const ids = await withUser(null, (c) =>
    bookingsStartingBetween(c, now, new Date(now.getTime() + hours * 3600e3)));
  let sent = 0;
  for (const id of ids) if (await notifyBooking(id, 'reminder')) sent++;
  return sent;
}
