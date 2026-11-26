/**
 * Authorization: the port of db/rls-tests.sql. Runs as the restricted i3_app
 * database user through withUser() and table(), exactly as pages do. Under
 * Postgres the database enforced these; under MongoDB src/lib/authz.ts does,
 * so this suite is what stands between a policy mistake and a data leak.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { ID, startTestDb } from './harness';

let env: Awaited<ReturnType<typeof startTestDb>>;
let withUser: typeof import('../src/lib/db').withUser;
let table: typeof import('../src/lib/authz').table;
let sys: typeof import('../src/lib/system');

before(async () => {
  env = await startTestDb();
  ({ withUser } = await import('../src/lib/db'));
  ({ table } = await import('../src/lib/authz'));
  sys = await import('../src/lib/system');
});
after(async () => { await env.stop(); });

/** Runs `fn` in a transaction that is always rolled back, like begin ... rollback. */
async function rolledBack(userId: string | null, fn: Parameters<typeof withUser>[1]) {
  const ROLLBACK = Symbol('rollback');
  await assert.rejects(withUser(userId, async (c) => { await fn(c); throw ROLLBACK; }), (e) => e === ROLLBACK);
}
/** The write must be refused by policy (and so roll back). */
const denied = (userId: string, fn: Parameters<typeof withUser>[1]) =>
  assert.rejects(withUser(userId, fn), { name: 'AuthzError' });

describe('Jordan (Northside student)', () => {
  test('sees the business registry and nothing of recruiting', () => withUser(ID.jordan, async (c) => {
    assert.equal(await table(c, 'organizations').count({ kind: 'business' }), 12);
    assert.equal(await table(c, 'organizations').count({ kind: 'school' }), 0, 'schools leaked to student');
    assert.equal(await table(c, 'contacts').count({ kind: 'teacher' }), 0, 'teachers leaked to student');
    assert.equal(await table(c, 'outreach_threads').count(), 2, 'own threads');
    assert.equal(await table(c, 'outreach_threads').count({ team_id: null }), 0, 'recruiting threads leaked');
  }));

  test('a join cannot reach teacher contacts either', () => withUser(ID.jordan, async (c) => {
    const rows = await table(c, 'organizations').aggregate([
      { $lookup: { from: 'contacts', localField: '_id', foreignField: 'organization_id', as: 'cs' } },
      { $unwind: '$cs' }, { $match: { 'cs.kind': 'teacher' } },
    ]);
    assert.equal(rows.length, 0);
  }));
});

describe('Priya (Lincoln student): cross-team privacy', () => {
  test('sees only her own team\'s threads and messages', () => withUser(ID.priya, async (c) => {
    assert.equal(await table(c, 'outreach_threads').count(), 1);
    assert.equal(await table(c, 'outreach_threads').count({ team_id: ID.northside }), 0, 'Northside threads leaked');
    assert.equal(await table(c, 'messages').count({ thread_id: ID.northsideThread }), 0, 'Northside bodies leaked');
  }));

  test('a $lookup from her own thread cannot pull another team\'s messages', () => withUser(ID.priya, async (c) => {
    const rows = await table(c, 'outreach_threads').aggregate<{ m: unknown[] }>([
      { $lookup: { from: 'messages', pipeline: [], as: 'm' } },
    ]);
    const visible = rows.flatMap((r) => r.m as { thread_id: string }[]);
    assert.ok(visible.every((m) => m.thread_id !== ID.northsideThread));
  }));

  test('sees that Northside holds Rosa\'s (claims are public, which is the dedupe)', () =>
    withUser(ID.priya, async (c) => {
      assert.equal(await table(c, 'claims').count({ organization_id: ID.rosas, status: 'active' }), 1);
    }));
});

describe('students cannot write outside their scope', () => {
  test('cannot add a school', () => denied(ID.jordan, (c) =>
    table(c, 'organizations').insert({ season_id: ID.season, kind: 'school', name: 'Sneaky High' })));

  test('cannot add a teacher contact', () => denied(ID.jordan, (c) =>
    table(c, 'contacts').insert({ organization_id: ID.rosas, kind: 'teacher', full_name: 'Sneaky', email: 'sneaky@x.example' })));

  test('cannot write a thread in another team\'s name', () => denied(ID.priya, (c) =>
    table(c, 'outreach_threads').insert({ contact_id: ID.rosa, team_id: ID.northside, sender_id: ID.priya, subject: 'spoofed' })));

  test('cannot write a recruiting thread (team_id null)', () => denied(ID.priya, (c) =>
    table(c, 'outreach_threads').insert({ contact_id: ID.rosa, team_id: null, sender_id: ID.priya, subject: 'sneaking in' })));

  test('cannot claim a business for another team', () => denied(ID.priya, (c) =>
    table(c, 'claims').insert({ organization_id: ID.southsideBooks, team_id: ID.northside })));

  test('cannot move her own thread to another team', () => denied(ID.priya, async (c) => {
    const [t] = await table(c, 'outreach_threads').find();
    await table(c, 'outreach_threads').update({ _id: t._id }, { $set: { team_id: ID.northside } });
  }));

  test('an update on another team\'s claim silently touches nothing, as RLS did', () => rolledBack(ID.priya, async (c) => {
    const touched = await table(c, 'claims').update({ organization_id: ID.rosas, status: 'active' },
      { $set: { status: 'released' } });
    assert.equal(touched.length, 0);
  }));

  test('cannot promote herself to admin (the old profiles_self hole)', () => rolledBack(ID.priya, async (c) => {
    const touched = await table(c, 'profiles').update({ _id: ID.priya }, { $set: { role: 'admin' } });
    assert.equal(touched.length, 0);
  }));
});

describe('other roles', () => {
  test('Sam (mentor) has no outreach or recruiting access', () => withUser(ID.sam, async (c) => {
    assert.equal(await table(c, 'outreach_threads').count(), 0);
    assert.equal(await table(c, 'contacts').count({ kind: 'teacher' }), 0);
  }));

  test('Dana (admin) sees everything', () => withUser(ID.admin, async (c) => {
    assert.equal(await table(c, 'organizations').count({ kind: 'school' }), 6);
    assert.equal(await table(c, 'contacts').count({ kind: 'teacher' }), 10);
    assert.equal(await table(c, 'outreach_threads').count(), 11);
  }));

  test('signed out sees nothing private', () => withUser(null, async (c) => {
    assert.equal(await table(c, 'organizations').count(), 0);
    assert.equal(await table(c, 'contacts').count(), 0);
    assert.equal(await table(c, 'outreach_threads').count(), 0);
  }));

  test('an unknown user id is treated as signed out', () => withUser('a0000000-0000-0000-0000-0000000000ff', async (c) => {
    assert.equal(c.user, null);
    assert.equal(await table(c, 'organizations').count(), 0);
  }));
});

describe('derived fields (the old composite foreign keys)', () => {
  test('4b: a contact\'s season always comes from its organisation', () => rolledBack(ID.admin, async (c) => {
    const ct = await table(c, 'contacts').insert({
      organization_id: ID.brookfield, season_id: '5ea50000-0000-0000-0000-999999999999',
      kind: 'teacher', full_name: 'Wrong Season', email: 'wrong@brookfield.example',
    });
    assert.equal(ct.season_id, ID.season);
    assert.equal(ct.org_kind, 'school');
  }));

  test('a reference to a missing row is rejected', () => assert.rejects(withUser(ID.admin, (c) =>
    table(c, 'claims').insert({ organization_id: '0b000000-0000-0000-0000-0000000000zz', team_id: ID.northside })),
  { name: 'ForeignKeyError', message: /references a missing organizations/ }));
});

describe('suppression and the follow-up queue', () => {
  test('REGRESSION (Mautic #9190): a soft bounce must not drop a teacher', () => rolledBack(ID.admin, async (c) => {
    const org = await table(c, 'organizations').insert({ season_id: ID.season, kind: 'school', name: 'Regression High' });
    const ct = await table(c, 'contacts').insert({ organization_id: org._id, kind: 'teacher', full_name: 'Soft Test', email: 'soft@regression.example' });
    assert.equal(await sys.isSuppressed(c, ct._id), false, 'baseline');
    await table(c, 'suppressions').insert({ contact_id: ct._id, reason: 'soft_bounce', blocks: false });
    assert.equal(await sys.isSuppressed(c, ct._id), false, 'after SOFT bounce  <-- THE BUG');
    await table(c, 'suppressions').insert({ contact_id: ct._id, reason: 'hard_bounce', blocks: true });
    assert.equal(await sys.isSuppressed(c, ct._id), true, 'after HARD bounce');
  }));

  test('isSuppressed reads the seeded states correctly', () => withUser(ID.admin, async (c) => {
    assert.equal(await sys.isSuppressed(c, ID.ramos), false, 'soft bounce');
    assert.equal(await sys.isSuppressed(c, ID.mrP), true, 'invalid address');
    assert.equal(await sys.isSuppressed(c, ID.byrne), true, 'unsubscribed');
    assert.equal(await sys.isSuppressed(c, ID.alvarez), false, 'clean');
    assert.equal(await sys.isSuppressed(c, ID.mrP, 'phone'), false, 'phone is independent of email');
  }));

  test('a student cannot read teacher suppressions', () => withUser(ID.jordan, async (c) => {
    assert.equal(await table(c, 'suppressions').count(), 0);
  }));

  test('suppression history survives: two rows for one contact', () => rolledBack(ID.admin, async (c) => {
    await table(c, 'suppressions').insert({ contact_id: ID.ramos, reason: 'soft_bounce', blocks: false });
    assert.equal(await table(c, 'suppressions').count({ contact_id: ID.ramos }), 2);
    assert.equal(await sys.isSuppressed(c, ID.ramos), false);
  }));

  test('an admin cannot delete a suppression', () => rolledBack(ID.admin, async (c) => {
    assert.equal(await table(c, 'suppressions').remove({ contact_id: ID.mrP }), 0);
  }));
});

describe('contact_events is append-only, even for an admin', () => {
  test('the policy refuses update and delete', () => rolledBack(ID.admin, async (c) => {
    assert.equal(await table(c, 'contact_events').count(), 3);
    assert.equal((await table(c, 'contact_events').update({}, { $set: { kind: 'tampered' } })).length, 0);
    assert.equal(await table(c, 'contact_events').remove({}), 0);
  }));

  test('and so does the database role, if code goes around the policy', () => rolledBack(ID.admin, async (c) => {
    await assert.rejects(c.db.collection('contact_events').updateMany({}, { $set: { kind: 'tampered' } }, { session: c.session }),
      { codeName: 'Unauthorized' });
  }));

  test('the database role cannot delete suppressions either', () => rolledBack(ID.admin, async (c) => {
    await assert.rejects(c.db.collection('suppressions').deleteMany({}, { session: c.session }), { codeName: 'Unauthorized' });
  }));
});

describe('opt-out', () => {
  const org = '0c000000-0000-0000-0000-0000000000bb';
  const ct = 'cc000000-0000-0000-0000-0000000000bb';
  let token = '';

  before(() => withUser(ID.admin, async (c) => {
    // Dedicated fixture: the opt-out has to commit, and an unliftable
    // unsubscribe on a seeded teacher would change every later test.
    await table(c, 'organizations').insert({ _id: org, season_id: ID.season, kind: 'school', name: 'ZZ Test Fixture School' });
    token = (await table(c, 'contacts').insert({
      _id: ct, organization_id: org, kind: 'teacher', full_name: 'ZZ Optout Fixture', email: 'optout-fixture@example.invalid',
    })).unsubscribe_token;
  }));

  test('the opt-out page cannot read contact data at all', () => withUser(null, async (c) => {
    assert.equal(await table(c, 'contacts').count(), 0);
  }));

  test('works with no session, and is idempotent', async () => {
    assert.equal(await withUser(null, (c) => sys.unsubscribeByToken(c, token, 'test')), true);
    assert.equal(await withUser(null, (c) => sys.unsubscribeByToken(c, token, 'test')), true);
    assert.equal(await withUser(null, (c) => sys.unsubscribeByToken(c, 'nope-nope-nope-nope', null)), false);

    await withUser(ID.admin, async (c) => {
      const rows = await table(c, 'suppressions').find({ contact_id: ct });
      assert.equal(rows.length, 1, 'idempotent');
      assert.equal(rows[0].reason, 'unsubscribed');
      assert.equal(rows[0].blocks, true);
      assert.equal(await sys.isSuppressed(c, ct), true);
      assert.equal(await table(c, 'contact_events').count({ contact_id: ct, kind: 'suppressed', actor_id: null }), 1);
      // Guard: the committing test must not have touched a seeded teacher.
      assert.equal(await table(c, 'suppressions').count({ contact_id: ID.alvarez }), 0);
    });
  });
});

describe('Phase 2a: webhooks', () => {
  const apply = (to: string, reason: string, blocks: boolean, note: string) =>
    (c: Parameters<typeof sys.applyDeliveryEvent>[0]) => sys.applyDeliveryEvent(c, { providerId: null, to, reason, blocks, note });

  test('bounce mapping: soft does not block, hard does', () => rolledBack(null, async (c) => {
    const id = await apply('mquinn@westgate.example', 'soft_bounce', false, 'mailbox full')(c);
    assert.ok(id);
    assert.equal(await sys.isSuppressed(c, id), false);
    await apply('mquinn@westgate.example', 'hard_bounce', true, 'no such user')(c);
    assert.equal(await sys.isSuppressed(c, id), true);
  }));

  test('address matching is case-insensitive, like citext', () => rolledBack(null, async (c) => {
    assert.ok(await apply('MQuinn@Westgate.Example', 'soft_bounce', false, 'x')(c));
  }));

  test('a blocking suppression is not duplicated by provider retries', () => rolledBack(null, async (c) => {
    const id = await apply('tiverson@westgate.example', 'hard_bounce', true, 'first')(c);
    await apply('tiverson@westgate.example', 'hard_bounce', true, 'again')(c);
    assert.equal(await c.db.collection('suppressions').countDocuments({ contact_id: id, blocks: true }, { session: c.session }), 1);
  }));

  test('repeat soft bounces accumulate', () => rolledBack(null, async (c) => {
    const id = await apply('mquinn@westgate.example', 'soft_bounce', false, 'one')(c);
    await apply('mquinn@westgate.example', 'soft_bounce', false, 'two')(c);
    assert.equal(await c.db.collection('suppressions').countDocuments({ contact_id: id, reason: 'soft_bounce' }, { session: c.session }), 2);
    assert.equal(await sys.isSuppressed(c, id!), false);
  }));

  test('a bounce for a contact we no longer have is dropped', () => rolledBack(null, async (c) => {
    assert.equal(await apply('nobody@nowhere.example', 'hard_bounce', true, 'x')(c), null);
  }));

  test('webhook_deliveries is unreachable through table(), even for an admin', () => withUser(ID.admin, async (c) => {
    assert.equal(await table(c, 'webhook_deliveries').count(), 0);
  }));

  test('recordWebhook reports a repeat as null', () => rolledBack(null, async (c) => {
    assert.ok(await sys.recordWebhook(c, 'resend', 'evt_test_1', 'email.bounced', {}));
    assert.equal(await sys.recordWebhook(c, 'resend', 'evt_test_1', 'email.bounced', {}), null);
  }));

  test('a reply token resolves to the thread owner with no session', async () => {
    const token = await withUser(ID.admin, async (c) =>
      (await table(c, 'outreach_threads').findOne({ _id: ID.northsideThread }))!.reply_token);
    await withUser(null, async (c) => {
      assert.equal(await table(c, 'outreach_threads').count(), 0);
      assert.equal(await sys.threadSenderByToken(c, token), ID.jordan);
      assert.equal(await sys.threadSenderByToken(c, 'nope'), null);
    });
  });

  test('the send cap counts per team, and per sender for recruiting', () => rolledBack(ID.admin, async (c) => {
    assert.equal(await sys.sendsLastDay(c, ID.northside, ID.admin), 0);
    await table(c, 'send_log').insert({ team_id: ID.northside, sender_id: ID.jordan });
    assert.equal(await sys.sendsLastDay(c, ID.northside, ID.admin), 1);
    assert.equal(await sys.sendsLastDay(c, ID.lincoln, ID.admin), 0);
    await table(c, 'send_log').insert({ team_id: null, sender_id: ID.admin });
    assert.equal(await sys.sendsLastDay(c, null, ID.admin), 1);
  }));
});

describe('scheduling', () => {
  test('a mentor cannot generate slots for another mentor', () => assert.rejects(
    withUser(ID.sam, (c) => sys.generateSlots(c, '0a000000-0000-0000-0000-000000000003')), /your own slots/));

  test('generating slots again creates none (idempotent)', () => rolledBack(ID.sam, async (c) => {
    assert.equal(await sys.generateSlots(c, ID.sam), 0);
  }));

  test('a booking is visible to the booking team and the mentor, not other teams', async () => {
    await withUser(ID.priya, async (c) => assert.equal(await table(c, 'bookings').count(), 1));
    await withUser(ID.jordan, async (c) => assert.equal(await table(c, 'bookings').count(), 0));
    const mentor = await withUser(ID.admin, async (c) => {
      const [b] = await table(c, 'bookings').find();
      return (await table(c, 'slots').findOne({ _id: b.slot_id }))!.mentor_id as string;
    });
    await withUser(mentor, async (c) => assert.equal(await table(c, 'bookings').count(), 1));
  });
});

describe('pages go through the policies', () => {
  // Under RLS a page could not bypass authorization. Here it could, by using
  // ctx.db directly, so this test is the guard.
  test('no file under src/app touches ctx.db or a raw collection', () => {
    const files: string[] = [];
    const walk = (d: string) => readdirSync(d).forEach((f) => {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(p)) files.push(p);
    });
    walk(join(__dirname, '..', 'src', 'app'));
    const offenders = files.filter((f) => /\bc\.db\b|\.db\.collection\(|insertBypassingPolicy|removeBypassingPolicy/.test(readFileSync(f, 'utf8')));
    assert.deepEqual(offenders, []);
  });
});
