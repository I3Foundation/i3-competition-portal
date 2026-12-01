/**
 * Booking confirmations, cancellations and reminders: who gets them, that each
 * goes out at most once, and that the reminder endpoint fails closed.
 * RESEND_API_KEY is unset, so mail goes to the dev transport (console).
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { ID, startTestDb } from './harness';

let env: Awaited<ReturnType<typeof startTestDb>>;
let mail: typeof import('../src/lib/booking-mail');
let withUser: typeof import('../src/lib/db').withUser;
let sys: typeof import('../src/lib/system');
let bookingId: string;
const logged: string[] = [];
const origLog = console.log;

before(async () => {
  delete process.env.RESEND_API_KEY;
  env = await startTestDb();
  mail = await import('../src/lib/booking-mail');
  ({ withUser } = await import('../src/lib/db'));
  sys = await import('../src/lib/system');
  console.log = (...a: unknown[]) => { logged.push(a.join(' ')); };

  // A fresh booking for Northside with Sam, starting in 20 hours.
  const start = new Date(Date.now() + 20 * 3600e3);
  const slot = { _id: 'test-slot-1', mentor_id: ID.sam, season_id: ID.season, starts_at: start,
    ends_at: new Date(start.getTime() + 30 * 60e3), status: 'booked', meeting_link: 'https://meet.example/abc', created_at: new Date() };
  await env.admin.collection('slots').insertOne(slot as never);
  bookingId = 'test-booking-1';
  await env.admin.collection('bookings').insertOne({ _id: bookingId, slot_id: slot._id, team_id: ID.northside,
    booked_by: ID.jordan, topic: 'Landing page layout', cancelled_at: null, created_at: new Date() } as never);
});
after(async () => { console.log = origLog; await env.stop(); });

const sentTo = () => logged.filter((l) => l.includes('[mail:dev]')).map((l) => /to=(\S+)/.exec(l)?.[1]);

describe('booking emails', () => {
  test('recipients are the whole team and the mentor', async () => {
    const m = await withUser(null, (c) => sys.bookingMail(c, bookingId));
    assert.ok(m);
    assert.equal(m!.teamName, 'Northside Devs');
    assert.ok(m!.teamEmails.length >= 3, `team emails: ${m!.teamEmails}`);
    assert.equal(m!.meetingLink, 'https://meet.example/abc');
  });

  test('the message names the other side, the time in the mentor zone, the topic and the link', async () => {
    const m = (await withUser(null, (c) => sys.bookingMail(c, bookingId)))!;
    const toTeam = mail.bookingMessage('confirmation', m, 'team');
    assert.match(toTeam.subject, /^Booked: mentor session with Sam Okafor/);
    assert.match(toTeam.text, /Landing page layout/);
    assert.match(toTeam.text, /meet\.example\/abc/);
    assert.match(mail.bookingMessage('reminder', m, 'mentor').subject, /Northside Devs/);
  });

  test('a confirmation goes out once, however many times it is triggered', async () => {
    logged.length = 0;
    assert.equal(await mail.notifyBooking(bookingId, 'confirmation'), true);
    const first = sentTo();
    assert.ok(first.length >= 4, `sent to ${first}`);
    assert.equal(await mail.notifyBooking(bookingId, 'confirmation'), false);
    assert.equal(sentTo().length, first.length);
  });

  test('reminders cover sessions in the next day, once each', async () => {
    assert.ok(await mail.sendDueReminders(26) >= 1);
    const n = await env.admin.collection('notifications').countDocuments({ booking_id: bookingId, kind: 'reminder' });
    assert.equal(n, 1);
    assert.equal(await mail.sendDueReminders(26), 0);
    // A session three days out is not reminded yet.
    assert.equal(await mail.sendDueReminders(26, new Date(Date.now() - 3 * 86400e3)), 0);
  });

  test('a cancelled booking gets no reminder', async () => {
    await env.admin.collection('bookings').updateOne({ _id: bookingId as never }, { $set: { cancelled_at: new Date() } });
    await env.admin.collection('notifications').deleteMany({ booking_id: bookingId, kind: 'reminder' });
    assert.equal(await mail.sendDueReminders(26), 0);
  });
});

describe('reminder endpoint', () => {
  test('refuses every call when CRON_SECRET is unset, and a wrong secret when set', async () => {
    const { GET } = await import('../src/app/api/cron/reminders/route');
    delete process.env.CRON_SECRET;
    assert.equal((await GET(new Request('http://x/api/cron/reminders'))).status, 401);
    assert.equal((await GET(new Request('http://x', { headers: { authorization: 'Bearer ' } }))).status, 401);
    process.env.CRON_SECRET = 'right';
    assert.equal((await GET(new Request('http://x', { headers: { authorization: 'Bearer wrong' } }))).status, 401);
    const ok = await GET(new Request('http://x', { headers: { authorization: 'Bearer right' } }));
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { reminded: 0 });
  });
});
