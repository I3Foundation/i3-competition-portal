import type { Document } from 'mongodb';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { activeSeasonId } from '@/lib/system';
import { leftJoin } from '@/lib/queries';
import { toChar } from '@/lib/tz';
import { requireRole } from '@/lib/session';
import { Flash } from '@/components/Flash';
import { DataSheet } from '@/components/DataSheet';
import { Workspace } from '@/components/Workspace';
import { BarList, Card, PageHeader, Stat, pct } from '@/components/ui';
import { editBusiness } from './actions';

export const dynamic = 'force-dynamic';

export default async function AdminBusinesses(
  { searchParams }: { searchParams: Promise<{ msg?: string; err?: string }> },
) {
  const user = await requireRole('admin');
  const { msg, err } = await searchParams;

  const rows = await withUser(user.id, async (c) => {
    const found = await table(c, 'organizations').aggregate<Document>([
      { $match: { kind: 'business', season_id: await activeSeasonId(c) } },
      { $lookup: {
        from: 'contacts', localField: '_id', foreignField: 'organization_id', as: 'ct',
        pipeline: [{ $match: { kind: 'business_owner' } }, { $limit: 1 }],
      } },
      { $set: { ct: { $first: '$ct' } } },
      { $lookup: {
        from: 'claims', localField: '_id', foreignField: 'organization_id', as: 'cl',
        pipeline: [{ $match: { status: 'active' } }],
      } },
      { $set: { cl: { $first: '$cl' } } },
      ...leftJoin('teams', 'cl.team_id', 't'),
      { $lookup: {
        from: 'outreach_threads', localField: 'ct._id', foreignField: 'contact_id', as: 'th',
        pipeline: [{ $sort: { last_activity_at: -1 } }, { $limit: 1 }],
      } },
      { $set: { th: { $first: '$th' } } },
      { $sort: { name: 1 } },
    ]);
    return found.map((o) => ({
      id: o._id as string, name: o.name as string, owner: o.ct?.full_name ?? null, email: o.ct?.email ?? null,
      phone: o.ct?.phone ?? null, category: o.category ?? null, notes: o.notes ?? null,
      team: o.t?.name ?? null, since: toChar(o.cl?.claimed_at, 'YYYY-MM-DD'),
      status: o.th?.status ?? null, thread: o.th?._id ?? null,
    }));
  });

  const claimed = rows.filter((r) => r.team);
  const byTeam = new Map<string, number>();
  for (const r of claimed) byTeam.set(r.team!, (byTeam.get(r.team!) ?? 0) + 1);
  const byCategory = new Map<string, number>();
  for (const r of rows) byCategory.set(r.category ?? 'uncategorised', (byCategory.get(r.category ?? 'uncategorised') ?? 0) + 1);
  const replied = rows.filter((r) => r.status === 'replied' || r.status === 'interested').length;

  return (
    <>
      <PageHeader title="Businesses">
        The shared registry teams claim from. Click a Category or Notes cell to edit it. Teams claim and release on the
        {' '}<a href="/businesses">registry page</a>.
      </PageHeader>
      <Flash msg={msg} err={err} />
      <Workspace
        sheet={
          <DataSheet
            storageKey="admin-businesses"
            csvName="businesses"
            defaultSort={{ key: 'name', dir: 'asc' }}
            columns={[
              { key: 'name', label: 'Business', sub: 'owner' },
              { key: 'email', label: 'Contact', sub: 'phone' },
              { key: 'category', label: 'Category', edit: editBusiness },
              { key: 'team', label: 'Held by', sub: 'since' },
              { key: 'status', label: 'Outreach', kind: 'badge' },
              { key: 'notes', label: 'Notes', wrap: true, edit: editBusiness },
            ]}
            rows={rows.map((r) => ({
              id: r.id,
              cells: { name: r.name, owner: r.owner, email: r.email, phone: r.phone, category: r.category,
                team: r.team ?? 'unclaimed', since: r.since ? `since ${r.since}` : null, status: r.status, notes: r.notes },
              links: r.thread ? { status: `/outreach/${r.thread}` } : undefined,
              tags: [r.team ? 'claimed' : 'unclaimed', ...(r.status ? [] : ['untouched'])],
              tone: r.status === 'replied' || r.status === 'interested' ? 'green' : r.team ? undefined : 'amber',
            }))}
            chips={[
              { tag: 'unclaimed', label: 'Unclaimed' }, { tag: 'claimed', label: 'Claimed' },
              { tag: 'untouched', label: 'No outreach yet' },
            ]}
            empty="No businesses this season yet. Teams add them on the registry page."
          />
        }
        summary={
          <>
            <div className="stats two">
              <Stat label="Businesses" value={rows.length} />
              <Stat label="Unclaimed" value={rows.length - claimed.length} tone="amber" />
              <Stat label="Claimed" value={claimed.length} hint={pct(claimed.length, rows.length)} tone="blue" />
              <Stat label="Replied" value={replied} tone="green" />
            </div>
            <Card title="Claims by team">
              <BarList items={[...byTeam.entries()].sort((a, b) => b[1] - a[1])
                .map(([label, n]) => ({ label, n, tone: 'primary' as const }))} />
            </Card>
            <Card title="Top categories">
              <BarList items={[...byCategory.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)
                .map(([label, n]) => ({ label, n, tone: 'violet' as const }))} />
            </Card>
          </>
        }
      />
    </>
  );
}
