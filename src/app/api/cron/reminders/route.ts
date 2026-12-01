import { timingSafeEqual } from 'node:crypto';
import { sendDueReminders } from '@/lib/booking-mail';

export const dynamic = 'force-dynamic';

/**
 * Daily mentor-session reminders, called by Vercel Cron (vercel.json). Vercel
 * sends `Authorization: Bearer $CRON_SECRET`. Fails closed: with no secret set
 * every call is refused, so nobody can trigger a mail-out by hitting the URL.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  const given = req.headers.get('authorization') ?? '';
  const want = `Bearer ${secret}`;
  const ok = Boolean(secret) && given.length === want.length
    && timingSafeEqual(Buffer.from(given), Buffer.from(want));
  if (!ok) return new Response('unauthorized', { status: 401 });

  const reminded = await sendDueReminders();
  return Response.json({ reminded });
}
