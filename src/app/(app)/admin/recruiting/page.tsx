import Link from 'next/link';
import type { Document } from 'mongodb';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { activeSeasonId, suppressedIds } from '@/lib/system';
import { innerJoin, latestThread } from '@/lib/queries';
import { needsFollowUp } from '@/lib/recruiting';
import { daysSince, toChar } from '@/lib/tz';
import { requireRole } from '@/lib/session';
import { Flash } from '@/components/Flash';
import { DataSheet, type SheetRow } from '@/components/DataSheet';
import { Workspace } from '@/components/Workspace';
import { BarList, Card, PageHeader, Stat, pct } from '@/components/ui';
import {
  bulkDraft, bulkLogContact, editContact, importRows, logContact, markReplied, markSoftBounce, markUnsendable,
} from './actions';

export const dynamic = 'force-dynamic';

const STATE_ORDER = ['never contacted', 'draft', 'sent', 'no_response', 'replied', 'interested', 'declined',
  'invalid_address', 'hard_bounce', 'unsubscribed', 'manual'];

export default async function Recruiting({
  searchParams,
}: { searchParams: Promise<{ msg?: string; err?: string; days?: string; view?: string }> }) {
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

    const rows = teachers.map((t) => {
      const reason = blocked.has(t._id) ? (blockedReason(t._id) ?? 'manual') : null;
      const status: string | null = t.t?.status ?? null;
      const soft = softBounces(t._id);
      // One word for where this teacher stands: a block wins, then the thread.
      const state = reason ?? status ?? 'never contacted';
      const followUp = needsFollowUp(t, blocked, cutoff);
      const replied = status === 'replied' || status === 'interested';
      return {
        id: t._id, name: t.full_name ?? null, email: t.email ?? null, school: t.o.name as string,
        role_title: t.role_title ?? null, notes: t.notes ?? null, state, followUp, replied,
        blocked: reason !== null, contacted: Boolean(t.t) && status !== 'draft', drafted: status === 'draft', soft,
        last: toChar(t.t?.last_activity_at, 'YYYY-MM-DD'),
        lastMs: t.t?.last_activity_at?.getTime() ?? null,
        days: t.t ? daysSince(t.t.last_activity_at) : null,
      };
    });

    // Schools nobody has replied from, coldest (least recently touched) first.
    const bySchool = new Map<string, { name: string; n: number; replied: number; last: number }>();
    for (const r of rows) {
      const s = bySchool.get(r.school) ?? { name: r.school, n: 0, replied: 0, last: -Infinity };
      s.n++; if (r.replied) s.replied++;
      s.last = Math.max(s.last, r.lastMs ?? -Infinity);
      bySchool.set(r.school, s);
    }
    const coldest = [...bySchool.values()].filter((s) => s.replied === 0)
      .sort((a, b) => a.last - b.last).slice(0, 5);

    const templates = (await table(c, 'email_templates').find({ kind: 'teacher', season_id: await activeSeasonId(c) },
      { sort: { name: 1 } })).map((t) => ({ id: t._id as string, name: t.name as string }));

    return { rows, coldest, templates };
  });

  const rows = data.rows;
  const total = rows.length;
  const contacted = rows.filter((r) => r.contacted).length;
  const replied = rows.filter((r) => r.replied).length;
  const queue = rows.filter((r) => r.followUp).length;
  const dead = rows.filter((r) => r.blocked).length;
  const stateCounts = new Map<string, number>();
  for (const r of rows) {
    stateCounts.set(r.state, (stateCounts.get(r.state) ?? 0) + 1);
  }
  const breakdown = [...stateCounts.entries()]
    .sort((a, b) => STATE_ORDER.indexOf(a[0]) - STATE_ORDER.indexOf(b[0]))
    .map(([label, n]) => ({ label, n }));

  const sheetRows: SheetRow[] = rows.map((r) => {
    const tags = [
      r.followUp && 'followup', !r.contacted && !r.blocked && 'never', r.drafted && 'drafted', r.replied && 'replied',
      r.blocked && 'blocked', r.soft > 0 && 'soft',
    ].filter(Boolean) as string[];
    return {
      id: r.id,
      cells: {
        name: r.name ?? '(no name)', email: r.email, school: r.school, role_title: r.role_title,
        state: r.state, last: r.last, days: r.days, soft: r.soft || null, notes: r.notes,
      },
      links: { name: `/contacts/${r.id}` },
      tags,
      tone: r.blocked ? 'red' : r.replied ? 'green' : r.followUp ? 'amber' : undefined,
      actions: r.blocked ? undefined : <RowActions id={r.id} />,
    };
  });

  return (
    <>
      <PageHeader title="Recruiting" right={
        <span className="row hint">Follow up after
          {[3, 7, 14].map((d) => (
            <Link key={d} href={`/admin/recruiting?days=${d}&view=followup`}
              className={`btn sm${d === days ? ' primary' : ''}`}>{d}d</Link>
          ))}
        </span>
      }>
        Teachers we contact to bring schools into the competition. Students cannot see any of this.
        <strong> Email</strong> sends from the portal and captures the reply; <strong>Mark contacted</strong>{' '}
        just records mail you sent yourself. Click a Title or Notes cell to edit it.
      </PageHeader>
      <Flash msg={sp.msg} err={sp.err} />

      <Workspace
        sheet={
          <DataSheet
            storageKey="recruiting"
            csvName="recruiting"
            defaultTag={sp.view ?? null}
            defaultSort={{ key: 'school', dir: 'asc' }}
            columns={[
              { key: 'name', label: 'Teacher', sub: 'email' },
              { key: 'school', label: 'School' },
              { key: 'state', label: 'State', kind: 'badge' },
              { key: 'last', label: 'Last contact', kind: 'date' },
              { key: 'days', label: 'Days', kind: 'num' },
              { key: 'soft', label: 'Soft', kind: 'num' },
              { key: 'role_title', label: 'Title', edit: editContact },
              { key: 'notes', label: 'Notes', wrap: true, edit: editContact },
            ]}
            rows={sheetRows}
            chips={[
              { tag: 'followup', label: `Needs follow-up (${days}d)` },
              { tag: 'never', label: 'Never contacted' },
              { tag: 'drafted', label: 'Drafted' },
              { tag: 'replied', label: 'Replied' },
              { tag: 'soft', label: 'Soft bounced' },
              { tag: 'blocked', label: "Can't contact" },
            ]}
            bulk={[
              { label: 'Mark contacted', action: bulkLogContact },
              ...(data.templates.length ? [{
                label: 'Draft emails', action: bulkDraft,
                fields: (
                  <select name="template_id" aria-label="Template" style={{ padding: '.1rem .4rem', fontSize: '.8rem' }}>
                    {data.templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                ),
              }] : []),
            ]}
            empty="No teachers yet. Paste your spreadsheet into Import on the right."
          />
        }
        summary={
          <>
            <div className="stats two">
              <Stat label="Teachers" value={total} hint={`${contacted} contacted`} />
              <Stat label="Reply rate" value={pct(replied, contacted)} hint={`${replied} replied`} tone="green" />
              <Stat label="Needs follow-up" value={queue} hint={`quiet ${days}+ days or never`} tone="amber"
                href={`/admin/recruiting?days=${days}&view=followup`} />
              <Stat label="Can't contact" value={dead} hint="bad address or opted out" tone="red" />
            </div>
            <Card title="Where everyone stands"><BarList items={breakdown} total={total || 1} /></Card>
            <Card title="Coldest schools">
              {data.coldest.length === 0 ? <p className="empty">Every school has at least one reply.</p> : (
                <ul className="plain">
                  {data.coldest.map((s) => (
                    <li key={s.name} className="row">
                      <span>{s.name}</span><span className="spacer" />
                      <span className="hint">{s.n} teacher{s.n === 1 ? '' : 's'} · {Number.isFinite(s.last)
                        ? `${Math.floor((Date.now() - s.last) / 86400e3)}d ago` : 'never'}</span>
                    </li>
                  ))}
                </ul>
              )}
              <p className="hint" style={{ margin: '.6rem 0 0' }}><Link href="/admin/schools">All schools →</Link></p>
            </Card>
            <Card>
              <details className="panel">
                <summary>Import from your spreadsheet</summary>
                <p className="hint">
                  Paste rows from Google Sheets (tab separated), with or without a header. Columns:{' '}
                  <code>Teacher · Email · School · Reply? · Last contacted · Notes</code>. &quot;Unable to
                  send&quot; or &quot;bad address&quot; in Notes imports as a permanent block; &quot;mailbox
                  full&quot; or &quot;soft bounce&quot; as a soft bounce that stays in the queue. Emails
                  already here are skipped, so re-pasting is safe.
                </p>
                <form action={importRows}>
                  <textarea name="tsv" rows={6} style={{ width: '100%' }}
                    placeholder={'J. Rivera\tjrivera@example.org\tExample High School\tNo\t9/1/2026\t'} />
                  <p style={{ margin: '.5rem 0 0' }}><button className="primary">Import</button></p>
                </form>
              </details>
            </Card>
          </>
        }
      />
    </>
  );
}

function RowActions({ id }: { id: string }) {
  return (
    <>
      <a className="btn sm primary" href={`/outreach/new?contact=${id}`} title="Compose and send from the portal">Email</a>
      <form className="inline" action={logContact}>
        <input type="hidden" name="id" value={id} />
        <button title="You emailed them outside the portal — just record it">Mark contacted</button>
      </form>
      <form className="inline" action={markReplied}>
        <input type="hidden" name="id" value={id} />
        <button title="They wrote back">Replied</button>
      </form>
      <form className="inline" action={markSoftBounce}>
        <input type="hidden" name="id" value={id} />
        <button title="Temporary failure — stays in the queue">Soft bounce</button>
      </form>
      <form className="inline" action={markUnsendable}>
        <input type="hidden" name="id" value={id} />
        <button className="danger" title="Address is permanently bad — removes from the queue">Can&apos;t send</button>
      </form>
    </>
  );
}
