/**
 * Sign-in: one-time email links and the session cookie. Runs as the
 * restricted i3_app database user, as the app does.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { ID, startTestDb } from './harness';

let env: Awaited<ReturnType<typeof startTestDb>>;
let withUser: typeof import('../src/lib/db').withUser;
let table: typeof import('../src/lib/authz').table;
let sys: typeof import('../src/lib/system');
let cookie: typeof import('../src/lib/session-cookie');

before(async () => {
  env = await startTestDb();
  ({ withUser } = await import('../src/lib/db'));
  ({ table } = await import('../src/lib/authz'));
  sys = await import('../src/lib/system');
  cookie = await import('../src/lib/session-cookie');
});
after(async () => { await env.stop(); });

const issue = (email: string) => withUser(null, (c) => sys.issueLoginToken(c, { email }));
const consume = (token: string) => withUser(null, (c) => sys.consumeLoginToken(c, token));

// Each test signs in a different seeded person, so the rate limit of one
// test never leaks into another.
describe('sign-in links', () => {
  test('a link signs in its owner once, and never again', async () => {
    const issued = await issue('jordan.r@example.edu');
    assert.ok(issued);
    assert.equal(issued.profileId, ID.jordan);
    assert.equal(await consume(issued.token), ID.jordan);
    assert.equal(await consume(issued.token), null);
  });

  test('the address is matched case-insensitively', async () => {
    const issued = await issue('  Priya.N@EXAMPLE.edu ');
    assert.equal(issued?.profileId, ID.priya);
  });

  test('an unknown address gets nothing (the form shows the same page either way)', async () => {
    assert.equal(await issue('nobody@example.invalid'), null);
  });

  test('the raw token is never stored, only its hash', async () => {
    const issued = (await issue('devon.h@example.edu'))!;
    const rows = await env.admin.collection('login_tokens').find({ profile_id: ID.devon }).toArray();
    assert.ok(rows.length > 0);
    assert.ok(rows.every((r) => r.token_hash !== issued.token));
    assert.ok(rows.some((r) => r.token_hash === sys.hashLoginToken(issued.token)));
  });

  test('an expired link fails', async () => {
    const issued = (await issue('admin@i3competition.com'))!;
    await env.admin.collection('login_tokens').updateOne(
      { token_hash: sys.hashLoginToken(issued.token) }, { $set: { expires_at: new Date(Date.now() - 1000) } });
    assert.equal(await consume(issued.token), null);
  });

  test('a made-up or truncated token fails', async () => {
    const issued = (await issue('sokafor@example.com'))!;
    assert.equal(await consume(issued.token.slice(0, -2)), null);
    assert.equal(await consume('x'.repeat(43)), null);
    assert.equal(await consume(''), null);
  });

  test(`at most ${5} links per person per 15 minutes`, async () => {
    for (let i = 0; i < sys.LOGIN_RATE_LIMIT; i++) assert.ok(await issue('rchen@example.com'), `link ${i + 1}`);
    assert.equal(await issue('rchen@example.com'), null);
  });

  test('clicked twice at once, a link signs in once', async () => {
    const issued = (await issue('mdiallo@example.com'))!;
    const results = await Promise.all([consume(issued.token), consume(issued.token)]);
    assert.deepEqual(results.filter(Boolean).length, 1);
  });

  test('an admin can make a 24-hour link for someone', async () => {
    const issued = (await withUser(ID.admin, (c) => sys.issueLoginToken(c, { profileId: ID.sam })))!;
    const row = await env.admin.collection('login_tokens').findOne({ token_hash: sys.hashLoginToken(issued.token) });
    assert.equal(row?.created_by, ID.admin);
    const hours = (row!.expires_at.getTime() - Date.now()) / 3600e3;
    assert.ok(hours > 23 && hours <= 24, `expires in ${hours}h`);
    assert.equal(await consume(issued.token), ID.sam);
  });

  test('nobody else can make a link for someone', async () => {
    await assert.rejects(withUser(ID.jordan, (c) => sys.issueLoginToken(c, { profileId: ID.admin })), /only an admin/);
    await assert.rejects(withUser(null, (c) => sys.issueLoginToken(c, { profileId: ID.admin })), /only an admin/);
  });

  test('login_tokens is unreachable through table(), even for an admin', () => withUser(ID.admin, async (c) => {
    assert.equal(await table(c, 'login_tokens').count(), 0);
  }));
});

describe('session cookie', () => {
  test('round-trips a profile id', () => {
    assert.equal(cookie.decodeSession(cookie.encodeSession(ID.jordan)), ID.jordan);
  });

  test(`expires after ${30} days`, () => {
    const raw = cookie.encodeSession(ID.jordan, Date.now());
    assert.equal(cookie.decodeSession(raw, Date.now() + 29 * 86400e3), ID.jordan);
    assert.equal(cookie.decodeSession(raw, Date.now() + 31 * 86400e3), null);
  });

  test('editing the id or the expiry breaks the signature', () => {
    const [, exp, sig] = cookie.encodeSession(ID.jordan).split('.');
    assert.equal(cookie.decodeSession(`${ID.admin}.${exp}.${sig}`), null);
    assert.equal(cookie.decodeSession(`${ID.jordan}.${Number(exp) + 86400 * 365}.${sig}`), null);
  });

  test('the old two-part dev cookie no longer works', () => {
    const [id, , sig] = cookie.encodeSession(ID.jordan).split('.');
    assert.equal(cookie.decodeSession(`${id}.${sig}`), null);
    assert.equal(cookie.decodeSession(undefined), null);
    assert.equal(cookie.decodeSession('garbage'), null);
  });

  test('production refuses to run without SESSION_SECRET, and hides the dev picker', () => {
    const saved = { env: process.env.NODE_ENV, secret: process.env.SESSION_SECRET };
    const e = process.env as Record<string, string | undefined>;
    try {
      e.NODE_ENV = 'production';
      delete e.SESSION_SECRET;
      assert.throws(() => cookie.encodeSession(ID.jordan), /SESSION_SECRET/);
      assert.equal(cookie.devLoginEnabled(), false);
      e.NODE_ENV = 'development';
      assert.equal(cookie.devLoginEnabled(), true);
    } finally {
      e.NODE_ENV = saved.env;
      if (saved.secret === undefined) delete e.SESSION_SECRET; else e.SESSION_SECRET = saved.secret;
    }
  });
});
