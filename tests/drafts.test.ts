/**
 * Drafts and templates: saving, sending, discarding, bulk drafting, and that
 * drafts follow the same access policy as every other thread.
 * RESEND_API_KEY is unset, so sends use the dev transport.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { ID, startTestDb } from './harness';

let env: Awaited<ReturnType<typeof startTestDb>>;
let withUser: typeof import('../src/lib/db').withUser;
let table: typeof import('../src/lib/authz').table;
let drafts: typeof import('../src/lib/drafts');
let needsFollowUp: typeof import('../src/lib/recruiting').needsFollowUp;

const admin = { actorId: ID.admin, actorName: 'Dana Whitfield', actorEmail: 'dana@example.org', teamId: null };

before(async () => {
  delete process.env.RESEND_API_KEY;
  env = await startTestDb();
  ({ withUser } = await import('../src/lib/db'));
  ({ table } = await import('../src/lib/authz'));
  drafts = await import('../src/lib/drafts');
  ({ needsFollowUp } = await import('../src/lib/recruiting'));
});
after(async () => { await env.stop(); });

const thread = (id: string) => env.admin.collection('outreach_threads').findOne({ _id: id as never });

describe('drafts', () => {
  test('save, edit, then send: the same thread becomes sent and the body is cleared', async () => {
    const saved = await drafts.saveDraft({ ...admin, contactId: ID.ramos, subject: 'Hello', body: 'first' });
    assert.ok(saved.ok);
    const id = saved.id;
    assert.equal((await thread(id))!.status, 'draft');

    const edited = await drafts.saveDraft({ ...admin, contactId: ID.ramos, draftId: id, subject: 'Hello again', body: 'second' });
    assert.ok(edited.ok && edited.id === id);
    assert.equal((await thread(id))!.draft_body, 'second');

    const sent = await drafts.sendDraft({ ...admin, draftId: id });
    assert.ok(sent.ok && sent.threadId === id, JSON.stringify(sent));
    const t = await thread(id);
    assert.equal(t!.status, 'sent');
    assert.equal(t!.subject, 'Hello again');
    assert.equal(t!.draft_body, null);
    const msgs = await env.admin.collection('messages').find({ thread_id: id }).toArray();
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0].body_text, 'second');

    // A sent thread is no longer a draft: it cannot be sent, edited or discarded as one.
    assert.deepEqual(await drafts.sendDraft({ ...admin, draftId: id }), { ok: false, reason: drafts.NOT_A_DRAFT });
    assert.equal(await drafts.discardDraft(ID.admin, id), false);
    const again = await drafts.saveDraft({ ...admin, contactId: ID.ramos, draftId: id, subject: 'x', body: 'y' });
    assert.ok(!again.ok);
  });

  test('a draft cannot be sent to an opted-out contact', async () => {
    const saved = await drafts.saveDraft({ ...admin, contactId: ID.byrne, subject: 'Hi', body: 'x' });
    assert.ok(saved.ok);
    const sent = await drafts.sendDraft({ ...admin, draftId: saved.id });
    assert.ok(!sent.ok);
    assert.equal((await thread(saved.id))!.status, 'draft');
  });

  test('discarding removes only the draft', async () => {
    const saved = await drafts.saveDraft({ ...admin, contactId: ID.alvarez, subject: 'Bye', body: 'x' });
    assert.ok(saved.ok);
    assert.equal(await drafts.discardDraft(ID.admin, saved.id), true);
    assert.equal(await thread(saved.id), null);
  });

  test("a student cannot see or send an organiser's draft", async () => {
    const saved = await drafts.saveDraft({ ...admin, contactId: ID.alvarez, subject: 'Private', body: 'x' });
    assert.ok(saved.ok);
    const seen = await withUser(ID.jordan, (c) => table(c, 'outreach_threads').findOne({ _id: saved.id }));
    assert.equal(seen, null);
    const r = await drafts.sendDraft({ actorId: ID.jordan, actorName: 'J', actorEmail: 'j@x', teamId: ID.northside, draftId: saved.id });
    assert.ok(!r.ok);
    assert.equal(await drafts.discardDraft(ID.jordan, saved.id), false);
    await drafts.discardDraft(ID.admin, saved.id);
  });

  test('an unsent draft keeps a teacher in the follow-up queue', () => {
    const t = { _id: 'x', t: { status: 'draft', last_activity_at: new Date() } };
    assert.equal(needsFollowUp(t, new Set(), Date.now() - 7 * 86400e3), true);
  });
});

describe('drafting from a template', () => {
  test('one personalised draft per teacher; opted-out, duplicate and wrong-audience rows are skipped', async () => {
    const tmpl = await env.admin.collection('email_templates').findOne({ kind: 'teacher', name: 'First invitation' });
    const r = await drafts.draftFromTemplate({
      actorId: ID.admin, actorName: 'Dana Whitfield', teamId: null, templateId: String(tmpl!._id),
      contactIds: [ID.alvarez, ID.byrne, ID.rosa],
    });
    assert.deepEqual(r, { created: 1, skipped: 2 }); // byrne opted out, rosa is a business owner
    const d = await env.admin.collection('outreach_threads').findOne({ contact_id: ID.alvarez, status: 'draft' });
    assert.ok(d);
    assert.match(d!.subject, /Brookfield/);
    assert.doesNotMatch(d!.draft_body, /\{\{/);
    assert.match(d!.draft_body, /Dana Whitfield/);

    const again = await drafts.draftFromTemplate({
      actorId: ID.admin, actorName: 'Dana', teamId: null, templateId: String(tmpl!._id), contactIds: [ID.alvarez],
    });
    assert.deepEqual(again, { created: 0, skipped: 1 });
  });

  test('a student cannot use an organiser-only contact', async () => {
    const tmpl = await env.admin.collection('email_templates').findOne({ kind: 'teacher' });
    const r = await drafts.draftFromTemplate({
      actorId: ID.jordan, actorName: 'J', teamId: ID.northside, templateId: String(tmpl!._id), contactIds: [ID.ramos],
    });
    assert.deepEqual(r, { created: 0, skipped: 1 });
  });

  test('only an admin can add or edit templates', async () => {
    await assert.rejects(withUser(ID.jordan, (c) => table(c, 'email_templates').insert({
      season_id: ID.season, kind: 'teacher', name: 'Sneaky', subject: 's', body_text: 'b',
    })));
    const t = await withUser(ID.admin, (c) => table(c, 'email_templates').insert({
      season_id: ID.season, kind: 'teacher', name: 'Admin made', subject: 's', body_text: 'b',
    }));
    assert.ok(t._id);
  });
});
