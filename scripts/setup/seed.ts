/**
 * Demo data so the portal is clickable immediately. Not for production.
 * A port of the old db/seed.sql: same rows, same fixed ids. scripts/seed.ts is the CLI.
 */
import { MongoClient, type Document } from 'mongodb';
import { withDefaults, type CollectionName, type Row } from '../../src/lib/schema';
import { generateSlots } from '../../src/lib/system';

const SEASON = '5ea50000-0000-0000-0000-000000000001';
const P = (n: string) => `a0000000-0000-0000-0000-${n.padStart(12, '0')}`;
const ADMIN = P('1');
const ago = (days: number) => new Date(Date.now() - days * 86400e3);

/** Loads the demo data. Returns how many slots were generated. */
export async function seedDatabase(uri: string, dbName: string): Promise<number> {
  const client = await new MongoClient(uri).connect();
  const db = client.db(dbName);
  const put = (name: CollectionName, rows: Document[]) =>
    db.collection<Row>(name).insertMany(rows.map((r) => withDefaults(name, r)));

  await put('seasons', [{ _id: SEASON, name: 'Fall 2026', starts_on: '2026-09-08', ends_on: '2026-12-18', is_active: true }]);

  await put('profiles', [
    [P('1'), 'admin@i3competition.com', 'Dana Whitfield', 'admin'],
    [P('2'), 'sokafor@example.com', 'Sam Okafor', 'mentor'],
    [P('3'), 'rchen@example.com', 'Rita Chen', 'mentor'],
    [P('4'), 'mdiallo@example.com', 'Marcus Diallo', 'mentor'],
    [P('5'), 'jordan.r@example.edu', 'Jordan Rivera', 'student'],
    [P('6'), 'amina.k@example.edu', 'Amina Khalil', 'student'],
    [P('7'), 'tyler.b@example.edu', 'Tyler Brooks', 'student'],
    [P('8'), 'priya.n@example.edu', 'Priya Nair', 'student'],
    [P('9'), 'luis.o@example.edu', 'Luis Ortega', 'student'],
    [P('a'), 'grace.l@example.edu', 'Grace Lim', 'student'],
    [P('b'), 'devon.h@example.edu', 'Devon Hayes', 'student'],
    [P('c'), 'sofia.m@example.edu', 'Sofia Marin', 'student'],
  ].map(([_id, email, full_name, role]) => ({ _id, email, full_name, role })));

  const T = (n: string) => `7ea50000-0000-0000-0000-00000000000${n}`;
  await put('teams', [
    { _id: T('1'), season_id: SEASON, name: 'Northside Devs', school: 'Northside High', team_email: 'northside@i3competition.com' },
    { _id: T('2'), season_id: SEASON, name: 'Lincoln Labs', school: 'Lincoln High', team_email: 'lincoln@i3competition.com' },
    { _id: T('3'), season_id: SEASON, name: 'Eastview Collective', school: 'Eastview High', team_email: 'eastview@i3competition.com' },
  ]);

  await put('team_members', ([
    [T('1'), '5', true], [T('1'), '6', false], [T('1'), '7', false],
    [T('2'), '8', true], [T('2'), '9', false], [T('2'), 'a', false],
    [T('3'), 'b', true], [T('3'), 'c', false],
  ] as const).map(([team_id, p, is_lead]) => ({ team_id, profile_id: P(p), season_id: SEASON, is_lead })));

  await put('mentor_profiles', [
    { _id: P('2'), bio: '15 years in local SEO and small business web presence.', expertise: ['SEO', 'Web Design', 'Analytics'], meeting_link: 'https://zoom.us/j/0000000001' },
    { _id: P('3'), bio: 'Product designer. Focused on UX research and usability testing.', expertise: ['UI Design', 'User Research', 'Figma'], meeting_link: 'https://zoom.us/j/0000000002' },
    { _id: P('4'), bio: 'Growth marketing consultant for restaurants and retail.', expertise: ['Social Media', 'Branding', 'Email Marketing'], meeting_link: 'https://zoom.us/j/0000000003' },
  ]);

  // ============================== RECRUITING ================================
  // Schools and the teachers we contact to bring teams in. All addresses use
  // .example, which cannot resolve -- nothing here can email a real person.
  const SC = (n: string) => `0c000000-0000-0000-0000-00000000000${n}`;
  await put('organizations', [
    [SC('1'), 'Brookfield Charter School', 'Charter'],
    [SC('2'), 'Carverton High School East', 'Public'],
    [SC('3'), 'Northside High School', 'Public'],
    [SC('4'), 'Eastview High School', 'Public'],
    [SC('5'), 'Riverbend Academy', 'Private'],
    [SC('6'), 'Westgate STEM Magnet', 'Magnet'],
  ].map(([_id, name, category]) => ({ _id, season_id: SEASON, kind: 'school', name, category, added_by: ADMIN })));

  const TC = (n: string) => `cc000000-0000-0000-0000-00000000000${n}`;
  const teacher = (id: string, org: string, full_name: string | null, email: string, role_title: string, notes: string | null) =>
    ({ _id: TC(id), organization_id: SC(org), season_id: SEASON, org_kind: 'school', kind: 'teacher',
       full_name, email, role_title, notes, added_by: ADMIN });
  await put('contacts', [
    // three teachers at one school: the grouping a flat sheet cannot show
    teacher('1', '1', 'R. Alvarez', 'ralvarez@brookfield.example', 'CS teacher', null),
    teacher('2', '1', 'T. Nakamura', 'tnakamura@brookfield.example', 'Business teacher', null),
    teacher('3', '1', null, 'careers@brookfield.example', 'Careers office', 'Front desk address, no name given'),
    // the "Unable to send" row: now a first-class state, not a note
    teacher('4', '2', 'Mr. P', 'mp.sanders@carverton.example', 'Teacher', 'Address bounced on first attempt'),
    teacher('5', '2', 'D. Ramos', 'dramos@carverton.example', 'CTE coordinator', null),
    teacher('6', '3', 'K. Osei', 'kosei@northside.example', 'CS teacher', 'Replied, wants a call'),
    teacher('7', '4', 'P. Sandoval', 'psandoval@eastview.example', 'Robotics club', null),
    teacher('8', '5', 'A. Byrne', 'abyrne@riverbend.example', 'Head of technology', null),
    // never contacted: shows up as "not yet contacted", distinct from "no reply"
    teacher('9', '6', 'T. Iverson', 'tiverson@westgate.example', 'STEM lead', null),
    teacher('a', '6', 'M. Quinn', 'mquinn@westgate.example', 'Counsellor', null),
  ]);

  await put('suppressions', [
    // The spreadsheet's "Unable to send" row, as a suppression that outlives any attempt.
    { contact_id: TC('4'), reason: 'invalid_address', blocks: true, comment: 'Address bounced on first attempt', source: 'import', created_by: ADMIN },
    // A SOFT bounce: recorded, visible, deliberately NOT blocking. D. Ramos must
    // still appear in the follow-up queue. This is the Mautic #9190 case.
    { contact_id: TC('5'), reason: 'soft_bounce', blocks: false, comment: 'Mailbox full', source: 'webhook', created_by: ADMIN },
    // One teacher has opted out. Permanent and unliftable.
    { contact_id: TC('8'), reason: 'unsubscribed', blocks: true, comment: 'Not interested this year', source: 'recipient' },
  ]);

  await put('contact_events', [
    { contact_id: TC('4'), kind: 'suppressed', actor_id: ADMIN, detail: { reason: 'invalid_address' } },
    { contact_id: TC('5'), kind: 'suppressed', actor_id: ADMIN, detail: { reason: 'soft_bounce' } },
    { contact_id: TC('8'), kind: 'suppressed', actor_id: null, detail: { reason: 'unsubscribed', source: 'recipient' } },
  ]);

  // Recruiting threads carry team_id = null: organiser work, invisible to students.
  const TH = (n: string) => `c0000000-0000-0000-0000-0000000000${n.padStart(2, '0')}`;
  await put('outreach_threads', ([
    ['11', '1', 'I3 Competition - inviting Brookfield Charter', 'sent', 24],
    ['12', '2', 'I3 Competition - inviting Brookfield Charter', 'sent', 11],
    ['13', '4', 'I3 Competition - Carverton East', 'bounced', 24],
    ['14', '5', 'I3 Competition - Carverton East', 'sent', 3],
    ['15', '6', 'I3 Competition - Northside', 'interested', 2],
    ['16', '7', 'I3 Competition - Eastview', 'replied', 6],
    ['17', '8', 'I3 Competition - Riverbend', 'declined', 9],
  ] as const).map(([id, c, subject, status, days]) =>
    ({ _id: TH(id), contact_id: TC(c), team_id: null, sender_id: ADMIN, subject, status, last_activity_at: ago(days) })));

  // ============================== PARTNERING ================================
  // Businesses that student teams pair with. Same collections, different kind.
  const B = (n: string) => `0b000000-0000-0000-0000-00000000000${n}`;
  await put('organizations', ([
    ['1', "Rosa's Panaderia", 'Bakery', '412 W Foster Ave', '5'],
    ['2', 'Uptown Cuts Barbershop', 'Barbershop', '1290 N Ashland', '5'],
    ['3', 'Green Leaf Grocery', 'Grocery', '88 Devon St', '8'],
    ['4', 'Batey Auto Repair', 'Auto', '2201 S Kedzie', '8'],
    ['5', 'Lotus Nail Studio', 'Salon', '740 Clark St', 'b'],
    ['6', 'Southside Books', 'Retail', '3310 S Halsted', 'b'],
    ['7', 'Taqueria El Sol', 'Restaurant', '1615 W 18th St', null],
    ['8', 'Bright Start Daycare', 'Childcare', '905 E 79th St', null],
    ['9', 'Pedal Pusher Bikes', 'Retail', '2044 N Milwaukee', null],
    ['a', 'Harmony Music Lessons', 'Education', '617 Oak Park Ave', null],
    ['b', 'Cornerstone Tailoring', 'Services', '129 S State St', null],
    ['c', 'Fresh Fade Studio', 'Salon', '5501 S Lake Park', null],
  ] as const).map(([n, name, category, address, by]) =>
    ({ _id: B(n), season_id: SEASON, kind: 'business', name, category, address, added_by: by ? P(by) : null })));

  const BC = (n: string) => `cb000000-0000-0000-0000-00000000000${n}`;
  await put('contacts', [
    ['1', 'Rosa Delgado', 'rosa@rosaspan.example'],
    ['2', 'Andre Mills', 'andre@uptowncuts.example'],
    ['3', 'Mei Tan', 'mei@greenleaf.example'],
    ['4', 'Hector Batey', 'hector@bateyauto.example'],
    ['5', 'Kim Tran', 'kim@lotusnails.example'],
    ['6', 'Naomi Price', 'naomi@southsidebooks.example'],
    ['7', 'Javier Nunez', 'javier@elsol.example'],
    ['8', 'Yvonne Adeyemi', 'yvonne@brightstart.example'],
    ['9', 'Cal Nystrom', 'cal@pedalpusher.example'],
    ['a', 'Dee Robinson', 'dee@harmonymusic.example'],
    ['b', 'Ahmed Siddiqui', 'ahmed@cornerstonetailor.example'],
    ['c', 'Trina Okoye', 'trina@freshfade.example'],
  ].map(([n, full_name, email]) => ({
    _id: BC(n), organization_id: B(n), season_id: SEASON, org_kind: 'business', kind: 'business_owner',
    full_name, email, phone: `555-01${String(parseInt(n, 16)).padStart(2, '0')}`, role_title: 'Owner',
  })));

  await put('claims', [
    { organization_id: B('1'), team_id: T('1'), claimed_by: P('5'), status: 'active' },
    { organization_id: B('2'), team_id: T('1'), claimed_by: P('5'), status: 'active' },
    { organization_id: B('3'), team_id: T('2'), claimed_by: P('8'), status: 'active' },
    { organization_id: B('5'), team_id: T('3'), claimed_by: P('b'), status: 'active' },
    { organization_id: B('4'), team_id: T('2'), claimed_by: P('8'), status: 'released' },
  ]);

  await put('outreach_threads', [
    { _id: TH('1'), contact_id: BC('1'), team_id: T('1'), sender_id: P('5'), subject: "Free website help for Rosa's Panaderia", status: 'interested', last_activity_at: ago(2) },
    { _id: TH('2'), contact_id: BC('2'), team_id: T('1'), sender_id: P('6'), subject: 'Students offering free digital help', status: 'sent', last_activity_at: ago(9) },
    { _id: TH('3'), contact_id: BC('3'), team_id: T('2'), sender_id: P('8'), subject: 'Partnership with Lincoln High students', status: 'replied', last_activity_at: ago(1) },
    { _id: TH('4'), contact_id: BC('5'), team_id: T('3'), sender_id: P('b'), subject: 'Eastview students - free web design', status: 'no_response', last_activity_at: ago(12) },
  ]);

  await put('messages', [
    { thread_id: TH('1'), direction: 'outbound', from_email: 'outreach@mail.i3competition.com', to_email: 'rosa@rosaspan.example', subject: "Free website help for Rosa's Panaderia", body_text: 'Hi Rosa, we are students with the I3 Competition...', sent_at: ago(5) },
    { thread_id: TH('1'), direction: 'inbound', from_email: 'rosa@rosaspan.example', to_email: 'r+abc123@mail.i3competition.com', subject: 'Re: Free website help', body_text: 'This sounds wonderful! Can we talk next week?', sent_at: ago(2) },
    { thread_id: TH('3'), direction: 'outbound', from_email: 'outreach@mail.i3competition.com', to_email: 'mei@greenleaf.example', subject: 'Partnership with Lincoln High students', body_text: 'Hello Ms. Tan, we are a team of students...', sent_at: ago(4) },
    { thread_id: TH('3'), direction: 'inbound', from_email: 'mei@greenleaf.example', to_email: 'r+def456@mail.i3competition.com', subject: 'Re: Partnership', body_text: 'What exactly would you need from me?', sent_at: ago(1) },
    { thread_id: TH('15'), direction: 'inbound', from_email: 'kosei@northside.example', to_email: 'r+ghi789@mail.i3competition.com', subject: 'Re: I3 Competition', body_text: 'Yes - I have two groups who would be keen. When do you need names?', sent_at: ago(2) },
  ]);

  // ============================== TEMPLATES =================================
  // Editable in the database so changing the pitch is not a deploy.
  // Placeholders: {{first_name}}, {{org_name}}, {{sender_name}}.
  await put('email_templates', [
    { season_id: SEASON, kind: 'teacher', name: 'First invitation',
      subject: 'Inviting {{org_name}} to the I3 Competition',
      body_text: [
        'Hi {{first_name}},', '',
        'I am writing from the I3 Competition, a program that pairs high school students with local small business owners to build them websites, apps and social media campaigns over about 14 weeks. It is free for the students and free for the businesses.', '',
        'We are looking for teachers at {{org_name}} who might know a few students who would get something out of it. Over 80% of participating teams are offered a summer internship by the business they worked with.', '',
        'Would you be open to a 15 minute call, or happy for me to send a one-page summary you could pass along?', '',
        'Thank you for your time,', '{{sender_name}}',
      ].join('\n') },
    { season_id: SEASON, kind: 'teacher', name: 'Follow-up',
      subject: 'Re: Inviting {{org_name}} to the I3 Competition',
      body_text: [
        'Hi {{first_name}},', '',
        'Just following up on my note about the I3 Competition in case it got buried. No problem at all if it is not a fit this year -- a one-line reply either way would really help me plan.', '',
        'Thanks,', '{{sender_name}}',
      ].join('\n') },
    { season_id: SEASON, kind: 'business_owner', name: 'First approach',
      subject: 'Free website help for {{org_name}}',
      body_text: [
        'Hello {{first_name}},', '',
        'We are a team of high school students taking part in the I3 Competition. Over the next few months we build a website, app or social media presence for a local business, at no cost and with mentoring from professional designers and developers.', '',
        'We would love to do that for {{org_name}}. It would need about an hour of your time up front to understand what you need, and occasional feedback after that.', '',
        'Would you be interested in hearing more?', '',
        'Thank you,', '{{sender_name}}',
      ].join('\n') },
  ]);

  // ============================== SCHEDULING ================================
  // Weekly mentor availability. weekday: 0=Sunday.
  await put('availability_rules', ([
    ['2', 2, '16:00', '18:00', 30],
    ['2', 4, '16:00', '17:30', 30],
    ['3', 3, '17:00', '19:00', 30],
    ['4', 1, '18:00', '20:00', 60],
    ['4', 6, '10:00', '12:00', 60],
  ] as const).map(([m, weekday, start_time, end_time, slot_minutes]) =>
    ({ mentor_id: P(m), season_id: SEASON, weekday, start_time, end_time, slot_minutes })));

  // Materialize the next 4 weeks of slots from those rules.
  const session = client.startSession();
  const ctx = { db, session, user: { id: ADMIN, role: 'admin' as const, teamId: null } };
  let slots = 0;
  for (const m of ['2', '3', '4']) slots += await generateSlots(ctx, P(m), 4);
  await session.endSession();

  // One slot already taken, so the booked state is visible.
  const first = await db.collection('slots').find({ status: 'open' }).sort({ starts_at: 1 }).limit(1).next();
  if (first) {
    await put('bookings', [{ slot_id: first._id, team_id: T('2'), booked_by: P('8'), topic: 'Feedback on our homepage wireframe' }]);
    await db.collection('slots').updateOne({ _id: first._id }, { $set: { status: 'booked' } });
  }

  await client.close();
  return slots;
}
