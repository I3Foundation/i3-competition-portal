import { redirect } from 'next/navigation';
import type { Document } from 'mongodb';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { activeSeasonId, suppressedIds } from '@/lib/system';
import { innerJoin, latestThread } from '@/lib/queries';
import { daysSince, toChar } from '@/lib/tz';
import { currentUser } from '@/lib/session';

export const dynamic = 'force-dynamic';

type Queue = {
  id: string; full_name: string | null; email: string | null; role_title: string | null;
  school: string; status: string | null; days: number | null; soft_bounces: number;
};
type School = {
  id: string; name: string; contacts: number; contacted: number;
  replied: number; blocked: number; last: string | null;
};
type Contact = {
  id: string; full_name: string | null; email: string | null; role_title: string | null;
  notes: string | null; school: string; status: string | null; last: string | null;
  blocked_reason: string | null; soft_bounces: number;
};

export default async function Recruiting({
  searchParams,
}: { searchParams: Promise<{ msg?: string; err?: string; days?: string }> }) {
  const user = await currentUser();
  if (!user) redirect('/login');
  if (user.role !== 'admin') redirect('/');
  const sp = await searchParams;
  const days = Math.max(1, Number(sp.days ?? 7) || 7);

  const data = await withUser(user.id, async (c) => {
    // Every teacher with their school and most recent thread, then the
    // suppression facts about them. Small enough to shape in code.
    const teachers = await table(c, 'contacts').aggregate<Document>([
      { $match: { kind: 'teacher' } },
      ...innerJoin('organizations', 'organization_id', 'o'),
      ...latestThread,
    ]);
    const ids = teachers.map((t) => t._id);
    const blocked = await suppressedIds(c, ids);
    const sups = await table(c, 'suppressions').find({ contact_id: { $in: ids }, lifted_at: null });
    const softBounces = (id: string) =>
      sups.filter((x) => x.contact_id === id && x.reason === 'soft_bounce').length;
    const blockedReason = (id: string) =>
      sups.find((x) => x.contact_id === id && x.channel === 'email' && x.blocks)?.reason ?? null;
    const cutoff = Date.now() - days * 86400e3;

    // The whole point of the tool: who needs a nudge this week. Contacts whose
    // address is known bad are excluded -- that is what "Unable to send" in the
    // spreadsheet's Notes column could never do. Soft bounces are deliberately
    // NOT excluded: a full mailbox is not a dead address.
    const queue = teachers
      .filter((t) => !blocked.has(t._id) && (!t.t
        || (['sent', 'no_response'].includes(t.t.status) && t.t.last_activity_at.getTime() < cutoff)))
      .sort((x, y) => (x.t?.last_activity_at?.getTime() ?? -Infinity) - (y.t?.last_activity_at?.getTime() ?? -Infinity))
      .map((t): Queue => ({
        id: t._id, full_name: t.full_name ?? null, email: t.email ?? null, role_title: t.role_title ?? null,
        school: t.o.name, status: t.t?.status ?? null,
        days: t.t ? daysSince(t.t.last_activity_at) : null, soft_bounces: softBounces(t._id),
      }));

    const schools = (await table(c, 'organizations').find({ kind: 'school' }, { sort: { name: 1 } }))
      .map((o): School => {
        const mine = teachers.filter((t) => t.organization_id === o._id);
        const last = Math.max(...mine.map((t) => t.t?.last_activity_at?.getTime() ?? -Infinity));
        return {
          id: o._id, name: o.name, contacts: mine.length,
          contacted: mine.filter((t) => t.t).length,
          replied: mine.filter((t) => ['replied', 'interested'].includes(t.t?.status)).length,
          blocked: mine.filter((t) => blocked.has(t._id)).length,
          last: Number.isFinite(last) ? toChar(new Date(last), 'Mon DD') : null,
        };
      });

    const byName = (x: string | null, y: string | null) =>
      x === y ? 0 : x === null ? 1 : y === null ? -1 : x.localeCompare(y, 'en', { sensitivity: 'base' });
    const contacts = [...teachers]
      .sort((x, y) => byName(x.o.name, y.o.name) || byName(x.full_name ?? null, y.full_name ?? null))
      .map((t): Contact => ({
        id: t._id, full_name: t.full_name ?? null, email: t.email ?? null, role_title: t.role_title ?? null,
        notes: t.notes ?? null, school: t.o.name, status: t.t?.status ?? null,
        last: toChar(t.t?.last_activity_at, 'YYYY-MM-DD'),
        blocked_reason: blockedReason(t._id), soft_bounces: softBounces(t._id),
      }));

    return { queue, schools, contacts };
  });

  return (
    <>
      <h1>Recruiting</h1>
      <p className="hint">
        Teachers we contact to bring schools into the competition. Replaces the
        tracking spreadsheet. Students cannot see any of this.
        {' '}<strong>Email</strong> sends from the portal and captures the reply;
        {' '}<strong>Mark contacted</strong> just records mail you sent yourself.
      </p>
      {sp.err && <p className="err">{sp.err}</p>}
      {sp.msg && <p className="hint"><strong>{sp.msg}</strong></p>}

      <h2>Needs follow-up</h2>
      <p className="hint">
        Never contacted, or contacted more than {days} days ago with no reply.
        Addresses marked unsendable are excluded — they can never be actioned, so
        listing them just wastes your time.{' '}
        <a href="/recruiting?days=3">3d</a> · <a href="/recruiting?days=7">7d</a> ·{' '}
        <a href="/recruiting?days=14">14d</a>
      </p>
      {data.queue.length === 0
        ? <p className="empty">Nobody is waiting. Everyone has been contacted recently or has replied.</p>
        : (
          <table>
            <thead><tr><th>Teacher</th><th>School</th><th>State</th><th>Actions</th></tr></thead>
            <tbody>
              {data.queue.map((q) => (
                <tr key={q.id}>
                  <td><a href={`/contacts/${q.id}`}>
                        {q.full_name ?? <span className="empty">no name</span>}</a>
                      <br /><span className="hint">{q.email}{q.role_title ? ` · ${q.role_title}` : ''}</span></td>
                  <td>{q.school}</td>
                  <td>{q.status === null
                        ? <strong>never contacted</strong>
                        : <>no reply · {q.days}d ago</>}
                      {q.soft_bounces > 0 && (
                        <><br /><span className="hint">
                          {q.soft_bounces} soft bounce{q.soft_bounces > 1 ? 'es' : ''} — still reachable
                        </span></>)}</td>
                  <td><Actions id={q.id} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

      <h2>By school</h2>
      <p className="hint">
        A flat list of teachers cannot tell you whether a school is actually cold.
        This can.
      </p>
      <table>
        <thead><tr><th>School</th><th>Teachers</th><th>Contacted</th>
                   <th>Replied</th><th>Can&apos;t contact</th><th>Last touch</th></tr></thead>
        <tbody>
          {data.schools.map((s) => (
            <tr key={s.id} className={s.replied > 0 ? 'mine' : undefined}>
              <td>{s.name}</td>
              <td className="num">{s.contacts}</td>
              <td className="num">{s.contacted}</td>
              <td className="num">{s.replied}</td>
              <td className="num">{s.blocked || ''}</td>
              <td>{s.last ?? <span className="empty">never</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>All contacts</h2>
      <table>
        <thead><tr><th>Teacher</th><th>School</th><th>Replied?</th>
                   <th>Last contacted</th><th>Notes</th><th>Actions</th></tr></thead>
        <tbody>
          {data.contacts.map((c) => {
            const blocked = c.blocked_reason !== null;
            const yes = c.status === 'replied' || c.status === 'interested';
            return (
              <tr key={c.id}>
                <td><a href={`/contacts/${c.id}`}>
                      {c.full_name ?? <span className="empty">no name</span>}</a>
                    <br /><span className="hint">{c.email}</span></td>
                <td>{c.school}</td>
                <td>{blocked
                      ? <strong>{c.blocked_reason!.replace(/_/g, ' ')}</strong>
                      : c.status == null ? <span className="empty">—</span>
                      : yes ? 'Yes' : 'No'}
                    {!blocked && c.soft_bounces > 0 && (
                      <><br /><span className="hint">{c.soft_bounces} soft</span></>)}</td>
                <td>{c.last ?? <span className="empty">never</span>}</td>
                <td>{c.notes ?? ''}</td>
                <td>{!blocked && <Actions id={c.id} />}</td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <h2>Import from your spreadsheet</h2>
      <p className="hint">
        Paste rows straight from Google Sheets (tab separated), with or without a
        header line. Columns in order: <code>Teacher · Email · School · Reply? ·
        Last contacted · Notes</code>. Notes are read for delivery state:
        &quot;unable to send&quot; or &quot;bad address&quot; imports as a
        permanent block, while &quot;mailbox full&quot; or &quot;soft
        bounce&quot; imports as a soft bounce that stays in the queue. Emails
        already in the registry are skipped, so re-pasting the same sheet is
        safe.
      </p>
      <form action={importRows}>
        <textarea name="tsv" rows={7} cols={90}
          placeholder={'J. Rivera\tjrivera@example.org\tExample High School\tNo\t9/1/2026\t'} />
        <p><button>Import</button></p>
      </form>
    </>
  );
}

function Actions({ id }: { id: string }) {
  return (
    <>
      <a href={`/outreach/new?contact=${id}`} title="Compose and send from the portal">Email</a>{' '}
      <form className="inline" action={logContact}>
        <input type="hidden" name="id" value={id} />
        <button title="You emailed them outside the portal — just record it">Mark contacted</button>
      </form>{' '}
      <form className="inline" action={markReplied}>
        <input type="hidden" name="id" value={id} />
        <button title="They wrote back">Replied</button>
      </form>{' '}
      <form className="inline" action={markSoftBounce}>
        <input type="hidden" name="id" value={id} />
        <button title="Temporary failure — stays in the queue">Soft bounce</button>
      </form>{' '}
      <form className="inline" action={markUnsendable}>
        <input type="hidden" name="id" value={id} />
        <button title="Address is permanently bad — removes from the queue">Can&apos;t send</button>
      </form>
    </>
  );
}

/** Append-only audit of anything that happens to a contact. */
async function logEvent(
  contactId: string, kind: string, userId: string | null, detail: object = {},
) {
  'use server';
  await withUser(userId, (c) =>
    table(c, 'contact_events').insert({ contact_id: contactId, kind, actor_id: userId, detail }));
}

/** Creates a thread if none exists, otherwise moves the newest one. */
async function upsertThread(contactId: string, status: string, userId: string, subject: string) {
  'use server';
  await withUser(userId, async (c) => {
    const threads = table(c, 'outreach_threads');
    const latest = await threads.findOne({ contact_id: contactId }, { sort: { last_activity_at: -1 } });
    if (latest) {
      await threads.update({ _id: latest._id }, { $set: { status, last_activity_at: new Date() } });
    } else {
      await threads.insert({ contact_id: contactId, team_id: null, sender_id: userId, subject, status });
    }
  });
}

async function logContact(formData: FormData) {
  'use server';
  const u = await currentUser();
  if (u?.role !== 'admin') redirect('/');
  const id = String(formData.get('id'));
  await upsertThread(id, 'sent', u.id, 'I3 Competition invitation');
  await logEvent(id, 'contacted', u.id);
  redirect('/recruiting?msg=' + encodeURIComponent('Marked as contacted today.'));
}

async function markReplied(formData: FormData) {
  'use server';
  const u = await currentUser();
  if (u?.role !== 'admin') redirect('/');
  const id = String(formData.get('id'));
  await upsertThread(id, 'replied', u.id, 'I3 Competition invitation');
  await logEvent(id, 'replied', u.id);
  redirect('/recruiting?msg=' + encodeURIComponent('Marked as replied.'));
}

/**
 * Temporary delivery failure. Recorded for visibility, but blocks=false so the
 * contact STAYS in the follow-up queue. Suppressing on a single soft bounce is
 * Mautic's #9190 bug and the thing this whole table exists to avoid.
 */
async function markSoftBounce(formData: FormData) {
  'use server';
  const u = await currentUser();
  if (u?.role !== 'admin') redirect('/');
  const id = String(formData.get('id'));
  await withUser(u.id, (c) => table(c, 'suppressions').insert({
    contact_id: id, channel: 'email', reason: 'soft_bounce', blocks: false, source: 'organiser', created_by: u.id,
  }));
  await logEvent(id, 'suppressed', u.id, { reason: 'soft_bounce', blocks: false });
  redirect('/recruiting?msg=' + encodeURIComponent(
    'Soft bounce recorded. They remain in the follow-up queue — a full mailbox '
    + 'is not a dead address.'));
}

/** Permanently bad address. Blocks sending; history is kept, not overwritten. */
async function markUnsendable(formData: FormData) {
  'use server';
  const u = await currentUser();
  if (u?.role !== 'admin') redirect('/');
  const id = String(formData.get('id'));
  await withUser(u.id, (c) => table(c, 'suppressions').insert({
    contact_id: id, channel: 'email', reason: 'invalid_address', blocks: true, source: 'organiser', created_by: u.id,
  }));
  await upsertThread(id, 'bounced', u.id, 'I3 Competition invitation');
  await logEvent(id, 'suppressed', u.id, { reason: 'invalid_address', blocks: true });
  redirect('/recruiting?msg=' + encodeURIComponent(
    'Marked unsendable. They will stay out of the follow-up queue.'));
}

async function importRows(formData: FormData) {
  'use server';
  const u = await currentUser();
  if (u?.role !== 'admin') redirect('/');
  const raw = String(formData.get('tsv') ?? '').trim();
  if (!raw) redirect('/recruiting?err=' + encodeURIComponent('Nothing pasted.'));

  const lines = raw.split(/\r?\n/).filter((l) => l.trim() !== '');
  if (/teacher/i.test(lines[0]) && /email/i.test(lines[0])) lines.shift();

  let added = 0, skipped = 0, schools = 0;
  const problems: string[] = [];

  await withUser(u.id, async (c) => {
    const season = await activeSeasonId(c);
    const orgs = table(c, 'organizations');
    const contacts = table(c, 'contacts');
    for (const line of lines) {
      const [name, email, school, reply, lastContacted, notes] =
        line.split('\t').map((x) => (x ?? '').trim());
      if (!school) { problems.push(`no school: ${line.slice(0, 40)}`); continue; }

      // Find or create the school. organizations is case-insensitive, so
      // "Example High" and "example high" are the same school.
      let org = await orgs.findOne({ season_id: season, kind: 'school', name: school });
      if (!org) {
        org = await orgs.insert({ season_id: season, kind: 'school', name: school, added_by: u.id });
        schools++;
      }

      // Read delivery state out of the free-text Notes column the spreadsheet
      // used. The soft/hard split matters: a spreadsheet saying "mailbox full"
      // must not permanently suppress, so it is imported as a non-blocking
      // soft bounce. Anything clearly terminal blocks.
      const n = notes ?? '';
      const soft = /soft bounce|mailbox full|over quota|try again|temporar/i.test(n);
      const dead = !soft && /unable to send|hard bounce|bounced|invalid|bad address|no such/i.test(n);

      // Emails already in the registry are skipped, so re-pasting is safe.
      if (email && await contacts.findOne({ season_id: season, email })) { skipped++; continue; }
      const contact = await contacts.insert({
        organization_id: org._id, kind: 'teacher',
        full_name: name || null, email: email || null, notes: notes || null, added_by: u.id,
      });
      added++;
      const contactId = contact._id;

      if (soft || dead) {
        await table(c, 'suppressions').insert({
          contact_id: contactId, channel: 'email', reason: soft ? 'soft_bounce' : 'invalid_address',
          blocks: !soft, comment: `Imported from spreadsheet notes: ${n.slice(0, 120)}`,
          source: 'import', created_by: u.id,
        });
      }

      await table(c, 'contact_events').insert({
        contact_id: contactId, kind: 'imported', actor_id: u.id, detail: { school, soft, dead },
      });

      const repliedYes = /^y/i.test(reply ?? '');
      const when = lastContacted ? new Date(lastContacted) : null;
      const valid = when && !Number.isNaN(when.getTime());
      if (valid || repliedYes || dead) {
        await table(c, 'outreach_threads').insert({
          contact_id: contactId, team_id: null, sender_id: u.id, subject: 'Imported from spreadsheet',
          status: dead ? 'bounced' : repliedYes ? 'replied' : 'sent',
          last_activity_at: valid ? when! : new Date(),
        });
      }
    }
  });

  const note = `Imported ${added} contact(s) across ${schools} new school(s). `
    + `${skipped} already present.`
    + (problems.length ? ` ${problems.length} row(s) skipped: ${problems.slice(0, 3).join('; ')}` : '');
  redirect('/recruiting?msg=' + encodeURIComponent(note));
}
