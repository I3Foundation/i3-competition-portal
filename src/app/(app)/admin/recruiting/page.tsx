import Link from 'next/link';
import type { Document } from 'mongodb';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { suppressedIds } from '@/lib/system';
import { innerJoin, latestThread } from '@/lib/queries';
import { needsFollowUp } from '@/lib/recruiting';
import { daysSince, toChar } from '@/lib/tz';
import { requireRole } from '@/lib/session';
import { Flash } from '@/components/Flash';
import {
  importRows, logContact, markReplied, markSoftBounce, markUnsendable,
} from './actions';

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
  const user = await requireRole('admin');
  const sp = await searchParams;
  const days = Math.max(1, Number(sp.days ?? 7) || 7);

  const data = await withUser(user.id, async (c) => {
    // Every teacher with their school and most recent thread, then the
    // suppression facts about them. Small enough to shape in code.
    const teachers = await table(c, 'contacts').aggregate<Document & { _id: string }>([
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

    // The whole point of the tool: who needs a nudge this week.
    const queue = teachers
      .filter((t) => needsFollowUp(t, blocked, cutoff))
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
      <Flash msg={sp.msg} err={sp.err} />

      <h2>Needs follow-up</h2>
      <p className="hint">
        Never contacted, or contacted more than {days} days ago with no reply.
        Addresses marked unsendable are excluded — they can never be actioned, so
        listing them just wastes your time.{' '}
        <Link href="/admin/recruiting?days=3">3d</Link> · <Link href="/admin/recruiting?days=7">7d</Link> ·{' '}
        <Link href="/admin/recruiting?days=14">14d</Link>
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
