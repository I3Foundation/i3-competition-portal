import type { Document } from 'mongodb';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { suppressedIds } from '@/lib/system';
import { latestThread } from '@/lib/queries';
import { toChar } from '@/lib/tz';
import { requireRole } from '@/lib/session';
import { DataSheet } from '@/components/DataSheet';
import { Workspace } from '@/components/Workspace';
import { BarList, Card, PageHeader, Stat, pct } from '@/components/ui';

export const dynamic = 'force-dynamic';

/**
 * The per-school rollup. A flat list of teachers cannot tell you whether a
 * school is actually cold; this can.
 */
export default async function Schools() {
  const user = await requireRole('admin');

  const schools = await withUser(user.id, async (c) => {
    const teachers = await table(c, 'contacts').aggregate<Document & { _id: string }>(
      [{ $match: { kind: 'teacher' } }, ...latestThread]);
    const blocked = await suppressedIds(c, teachers.map((t) => t._id));
    return (await table(c, 'organizations').find({ kind: 'school' }, { sort: { name: 1 } })).map((o) => {
      const mine = teachers.filter((t) => t.organization_id === o._id);
      const last = Math.max(...mine.map((t) => t.t?.last_activity_at?.getTime() ?? -Infinity));
      const replied = mine.filter((t) => ['replied', 'interested'].includes(t.t?.status)).length;
      const contacted = mine.filter((t) => t.t && t.t.status !== 'draft').length;
      return {
        id: o._id as string, name: o.name as string, teachers: mine.length, contacted, replied,
        blocked: mine.filter((t) => blocked.has(t._id)).length,
        last: Number.isFinite(last) ? toChar(new Date(last), 'YYYY-MM-DD') : null,
        state: replied > 0 ? 'replied' : contacted > 0 ? 'waiting' : 'never contacted',
      };
    });
  });

  const n = schools.length;
  const warm = schools.filter((s) => s.state === 'replied').length;
  const waiting = schools.filter((s) => s.state === 'waiting').length;
  const cold = schools.filter((s) => s.state === 'never contacted').length;
  const teachers = schools.reduce((a, s) => a + s.teachers, 0);

  return (
    <>
      <PageHeader title="Schools">
        Every school in the recruiting list, rolled up from its teachers. A school is warm once any teacher there has replied.
      </PageHeader>
      <Workspace
        sheet={
          <DataSheet
            storageKey="schools"
            csvName="schools"
            defaultSort={{ key: 'name', dir: 'asc' }}
            columns={[
              { key: 'name', label: 'School' },
              { key: 'state', label: 'State', kind: 'badge' },
              { key: 'teachers', label: 'Teachers', kind: 'num' },
              { key: 'contacted', label: 'Contacted', kind: 'num' },
              { key: 'replied', label: 'Replied', kind: 'num' },
              { key: 'blocked', label: "Can't contact", kind: 'num' },
              { key: 'last', label: 'Last touch', kind: 'date' },
            ]}
            rows={schools.map((s) => ({
              id: s.id,
              cells: { name: s.name, state: s.state, teachers: s.teachers, contacted: s.contacted,
                replied: s.replied, blocked: s.blocked || null, last: s.last },
              tags: [s.state === 'replied' ? 'warm' : s.state === 'waiting' ? 'waiting' : 'cold'],
              tone: s.state === 'replied' ? 'green' : s.state === 'waiting' ? 'amber' : undefined,
            }))}
            chips={[
              { tag: 'warm', label: 'Replied' }, { tag: 'waiting', label: 'Waiting' }, { tag: 'cold', label: 'Never contacted' },
            ]}
            empty="No schools yet. Importing teachers on the Recruiting tab creates them."
          />
        }
        summary={
          <>
            <div className="stats two">
              <Stat label="Schools" value={n} hint={`${teachers} teachers`} />
              <Stat label="Warm" value={warm} hint={`${pct(warm, n)} of schools`} tone="green" />
              <Stat label="Waiting" value={waiting} hint="contacted, no reply yet" tone="amber" />
              <Stat label="Untouched" value={cold} tone="slate" />
            </div>
            <Card title="Schools by state">
              <BarList total={n || 1} items={[
                { label: 'replied', n: warm, tone: 'green' },
                { label: 'waiting', n: waiting, tone: 'amber' },
                { label: 'never contacted', n: cold, tone: 'slate' },
              ]} />
            </Card>
            <Card title="Average">
              <p style={{ margin: 0 }}>{n ? (teachers / n).toFixed(1) : '0'} teachers per school.</p>
            </Card>
          </>
        }
      />
    </>
  );
}
