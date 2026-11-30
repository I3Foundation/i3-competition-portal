/**
 * Integrity guarantees: the port of db/constraint-tests.sql. Runs as the
 * superuser, as the original did, so these test the database rules alone
 * (indexes and validators), not the access policies.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { Db, Document } from 'mongodb';
import { DUPLICATE_KEY, VALIDATION_FAILED, withDefaults, type CollectionName, type Row } from '../src/lib/schema';
import { ID, startTestDb } from './harness';

let env: Awaited<ReturnType<typeof startTestDb>>;
let db: Db;
const insert = (name: CollectionName, doc: Document) => db.collection<Row>(name).insertOne(withDefaults(name, doc));
const rejects = (p: Promise<unknown>, code: number) => assert.rejects(p, (e: { code?: number }) => e.code === code);

before(async () => { env = await startTestDb(); db = env.admin; });
after(async () => { await env.stop(); });

describe('claims', () => {
  test('1: two teams cannot both hold the same business', async () => {
    await insert('claims', { organization_id: ID.southsideBooks, team_id: ID.northside });
    await rejects(insert('claims', { organization_id: ID.southsideBooks, team_id: ID.lincoln }), DUPLICATE_KEY);
  });

  test('2: after release, another team can claim', async () => {
    await db.collection('claims').updateMany({ organization_id: ID.southsideBooks, status: 'active' },
      { $set: { status: 'released', released_at: new Date() } });
    await insert('claims', { organization_id: ID.southsideBooks, team_id: ID.lincoln });
  });
});

describe('contacts and organizations', () => {
  const teacher = (email: string) => ({
    organization_id: ID.carverton, season_id: ID.season, org_kind: 'school', kind: 'teacher',
    full_name: 'Impostor', email,
  });

  test('3: duplicate email in one season is rejected', async () => {
    await rejects(insert('contacts', teacher('ralvarez@brookfield.example')), DUPLICATE_KEY);
  });

  test('3b: a case variant of that email collides too', async () => {
    await rejects(insert('contacts', teacher('RALVAREZ@Brookfield.Example')), DUPLICATE_KEY);
  });

  test('3c: the same school in different casing is rejected', async () => {
    await rejects(insert('organizations', { season_id: ID.season, kind: 'school', name: 'brookfield charter school' }),
      DUPLICATE_KEY);
  });

  test('any number of contacts may have no email', async () => {
    await insert('contacts', { ...teacher('x'), email: null });
    await insert('contacts', { ...teacher('x'), email: null });
  });
});

describe('teams', () => {
  test('4: a student cannot be on two teams in one season', async () => {
    await rejects(insert('team_members', { team_id: ID.lincoln, profile_id: ID.jordan, season_id: ID.season }),
      DUPLICATE_KEY);
  });

  // 4b (a contact whose season contradicts its organisation's) is enforced by
  // table().insert copying season_id from the parent; see authz.test.ts.
});

describe('scheduling', () => {
  test('5: a slot cannot be booked twice', async () => {
    const slot = await db.collection('slots').findOne({ status: 'open' }, { sort: { starts_at: 1 } });
    await insert('bookings', { slot_id: slot!._id, team_id: ID.northside, booked_by: ID.jordan });
    await rejects(insert('bookings', { slot_id: slot!._id, team_id: ID.eastview, booked_by: ID.devon }), DUPLICATE_KEY);
  });

  test('6: only one season can be active', async () => {
    await rejects(insert('seasons', { name: 'Spring 2027', starts_on: '2027-01-10', ends_on: '2027-05-10', is_active: true }),
      DUPLICATE_KEY);
  });

  test('7: a reminder sends once per booking', async () => {
    const b = await db.collection('bookings').findOne({});
    await insert('notifications', { booking_id: b!._id, kind: 'reminder_24h' });
    await rejects(insert('notifications', { booking_id: b!._id, kind: 'reminder_24h' }), DUPLICATE_KEY);
  });

  test('availability end time must be after start time', async () => {
    await rejects(insert('availability_rules', {
      mentor_id: ID.sam, season_id: ID.season, weekday: 2, start_time: '18:00', end_time: '16:00',
    }), VALIDATION_FAILED);
  });

  test('weekday must be 0-6', async () => {
    await rejects(insert('availability_rules', {
      mentor_id: ID.sam, season_id: ID.season, weekday: 7, start_time: '16:00', end_time: '18:00',
    }), VALIDATION_FAILED);
  });
});

// Run as the superuser: the app's database role cannot delete contact history
// at all, so erasing a contact is a maintenance job, not something a page does.
describe('cascades', () => {
  test('8: deleting a school removes its teachers', async () => {
    const { removeBypassingPolicy } = await import('../src/lib/authz');
    const org = '0c000000-0000-0000-0000-0000000000ff';
    await insert('organizations', { _id: org, season_id: ID.season, kind: 'school', name: 'Doomed High' });
    await insert('contacts', { organization_id: org, season_id: ID.season, org_kind: 'school', kind: 'teacher',
      full_name: 'Temp', email: 'temp@doomed.example' });
    await env.asSuperuser((c) => removeBypassingPolicy(c, 'organizations', { _id: org }));
    assert.equal(await db.collection('contacts').countDocuments({ organization_id: org }), 0);
  });

  test('14: deleting a contact removes its suppressions and events', async () => {
    const { removeBypassingPolicy } = await import('../src/lib/authz');
    const org = '0c000000-0000-0000-0000-0000000000fe';
    const ct = 'cc000000-0000-0000-0000-0000000000fe';
    await insert('organizations', { _id: org, season_id: ID.season, kind: 'school', name: 'Cascade High' });
    await insert('contacts', { _id: ct, organization_id: org, season_id: ID.season, org_kind: 'school',
      kind: 'teacher', full_name: 'Doomed', email: 'doomed@cascade.example' });
    await insert('suppressions', { contact_id: ct, reason: 'hard_bounce', blocks: true });
    await insert('contact_events', { contact_id: ct, kind: 'imported' });
    await env.asSuperuser((c) => removeBypassingPolicy(c, 'contacts', { _id: ct }));
    assert.equal(await db.collection('suppressions').countDocuments({ contact_id: ct }), 0);
    assert.equal(await db.collection('contact_events').countDocuments({ contact_id: ct }), 0);
  });
});

describe('suppressions', () => {
  test('9: an unsubscribe cannot be lifted', async () => {
    await rejects(db.collection('suppressions').updateMany({ reason: 'unsubscribed' },
      { $set: { lifted_at: new Date() } }), VALIDATION_FAILED);
  });

  test('10: a soft bounce cannot block', async () => {
    await rejects(insert('suppressions', { contact_id: ID.alvarez, reason: 'soft_bounce', blocks: true }), VALIDATION_FAILED);
  });

  test('11: an unsubscribe must block', async () => {
    await rejects(insert('suppressions', { contact_id: ID.alvarez, reason: 'unsubscribed', blocks: false }), VALIDATION_FAILED);
  });

  test('12: a hard bounce must block', async () => {
    await rejects(insert('suppressions', { contact_id: ID.alvarez, reason: 'hard_bounce', blocks: false }), VALIDATION_FAILED);
  });

  test('13: a non-blocking soft bounce is allowed', async () => {
    await insert('suppressions', { contact_id: ID.alvarez, reason: 'soft_bounce', blocks: false });
  });

  test('an unknown reason is rejected', async () => {
    await rejects(insert('suppressions', { contact_id: ID.alvarez, reason: 'bounced', blocks: true }), VALIDATION_FAILED);
  });
});

describe('email (Phase 2a)', () => {
  const msg = (direction: string, provider_message_id: string) => ({
    thread_id: ID.northsideThread, direction, from_email: 'a@x.example', to_email: 'b@y.example', provider_message_id,
  });

  test('15: outbound provider ids may repeat', async () => {
    await insert('messages', msg('outbound', 'dup-provider-id'));
    await insert('messages', msg('outbound', 'dup-provider-id'));
  });

  test('16: inbound provider ids may not repeat', async () => {
    await insert('messages', msg('inbound', 'dup-inbound-id'));
    await rejects(insert('messages', msg('inbound', 'dup-inbound-id')), DUPLICATE_KEY);
  });

  test('17: one webhook delivery is recorded once', async () => {
    const d = { provider: 'resend', event_id: 'evt_dup', event_type: 'email.bounced', payload: {} };
    await insert('webhook_deliveries', d);
    await rejects(insert('webhook_deliveries', d), DUPLICATE_KEY);
  });

  test('18: a template name is unique per season and flow', async () => {
    await rejects(insert('email_templates', {
      season_id: ID.season, kind: 'teacher', name: 'First invitation', subject: 'x', body_text: 'y',
    }), DUPLICATE_KEY);
  });

  test('a misspelled field is rejected rather than stored', async () => {
    await rejects(insert('messages', { ...msg('outbound', 'x'), boddy_text: 'typo' }), VALIDATION_FAILED);
  });
});
