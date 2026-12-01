import Link from 'next/link';
import type { Document } from 'mongodb';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { activeSeasonId } from '@/lib/system';
import { leftJoin } from '@/lib/queries';
import { similarity } from '@/lib/similarity';
import { toChar } from '@/lib/tz';
import { requireUser } from '@/lib/session';
import { Flash } from '@/components/Flash';
import { Badge, PageHeader, Stat } from '@/components/ui';
import { addBusiness, claim, release } from './actions';

export const dynamic = 'force-dynamic';

type Row = {
  id: string; name: string; owner_name: string | null; email: string | null;
  phone: string | null; category: string | null; address: string | null;
  claim_team_id: string | null; claim_team_name: string | null;
  claimed_on: string | null; thread_id: string | null; contact_id: string | null;
  similar_to: string | null;
};

export default async function Businesses(
  { searchParams }: { searchParams: Promise<{ msg?: string; err?: string }> },
) {
  const user = await requireUser();
  const { msg, err } = await searchParams;

  const rows = await withUser(user.id, async (c) => {
    const found = await table(c, 'organizations').aggregate<Document>([
      { $match: { kind: 'business', season_id: await activeSeasonId(c) } },
      { $lookup: {
        from: 'contacts', localField: '_id', foreignField: 'organization_id', as: 'ct',
        pipeline: [{ $match: { kind: 'business_owner' } }],
      } },
      { $unwind: { path: '$ct', preserveNullAndEmptyArrays: true } },
      { $lookup: {
        from: 'claims', localField: '_id', foreignField: 'organization_id', as: 'cl',
        pipeline: [{ $match: { status: 'active' } }],
      } },
      { $unwind: { path: '$cl', preserveNullAndEmptyArrays: true } },
      ...leftJoin('teams', 'cl.team_id', 't'),
      { $lookup: {
        from: 'outreach_threads', localField: 'ct._id', foreignField: 'contact_id', as: 'th',
        pipeline: [{ $limit: 1 }],
      } },
      { $sort: { name: 1 } },
    ]);
    return found.map((o): Row => ({
      id: o._id, name: o.name, owner_name: o.ct?.full_name ?? null,
      email: o.ct?.email ?? null, phone: o.ct?.phone ?? null,
      category: o.category ?? null, address: o.address ?? null,
      claim_team_id: o.cl?.team_id ?? null, claim_team_name: o.t?.name ?? null,
      claimed_on: toChar(o.cl?.claimed_at, 'Mon DD'),
      thread_id: o.ct ? (o.th[0]?._id ?? null) : null,
      contact_id: o.ct?._id ?? null,
      // Soft duplicate detection. Exact email duplicates are blocked by the
      // database; near-identical names only get flagged, because two
      // genuinely different shops can share a name.
      similar_to: found
        .filter((o2) => o2._id !== o._id && similarity(o2.name, o.name) > 0.45)
        .map((o2) => o2.name).filter((n, i, all) => all.indexOf(n) === i).join(', ') || null,
    }));
  });

  const unclaimed = rows.filter((r) => !r.claim_team_id).length;

  return (
    <>
      <PageHeader title="Business registry" right={<a className="btn" href="#add">Add a business</a>}>
        Shared across every team this season. Claim a business before you contact it. Only one team can hold
        it at a time, even if two click at the same instant.
      </PageHeader>
      <Flash msg={msg} err={err} />
      <div className="stats">
        <Stat label="Businesses" value={rows.length} />
        <Stat label="Unclaimed" value={unclaimed} tone="green" />
        {user.team_id && <Stat label="Held by your team" value={rows.filter((r) => r.claim_team_id === user.team_id).length} tone="blue" />}
      </div>

      <table>
        <thead>
          <tr>
            <th>Business</th><th>Contact</th><th>Category</th>
            <th>Held by</th><th>Action</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const mine = r.claim_team_id && r.claim_team_id === user.team_id;
            return (
              <tr key={r.id} className={mine ? 'mine' : undefined}>
                <td>
                  {r.name}
                  {r.owner_name && <><br /><span className="hint">{r.owner_name}</span></>}
                  {r.similar_to && (
                    <><br /><span className="hint">⚠ similar name already in registry: {r.similar_to}</span></>
                  )}
                </td>
                <td>
                  {r.email ?? <span className="empty">no email</span>}
                  {r.phone && <><br />{r.phone}</>}
                </td>
                <td>{r.category ?? <span className="empty">—</span>}</td>
                <td>
                  {r.claim_team_name
                    ? <><Badge tone={mine ? 'primary' : 'blue'}>{mine ? 'your team' : r.claim_team_name}</Badge>
                        {r.claimed_on && <><br /><span className="hint">since {r.claimed_on}</span></>}</>
                    : <Badge tone="green">available</Badge>}
                </td>
                <td>
                  {!r.claim_team_id && user.team_id && (
                    <form className="inline" action={claim}>
                      <input type="hidden" name="id" value={r.id} />
                      <button className="primary sm">Claim</button>
                    </form>
                  )}
                  {(mine || user.role === 'admin') && r.claim_team_id && (
                    <form className="inline" action={release}>
                      <input type="hidden" name="id" value={r.id} />
                      <button className="sm">Release</button>
                    </form>
                  )}
                  {mine && r.contact_id && (r.thread_id
                    ? <> <Link href={`/outreach/${r.thread_id}`}>thread</Link></>
                    : <> <Link href={`/outreach/new?contact=${r.contact_id}`}>log contact</Link></>)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <h2 id="add">Add a business</h2>
      <p className="hint">
        Duplicate email addresses are rejected outright. Similar names are only
        flagged, since two real businesses can legitimately share one.
      </p>
      <form action={addBusiness}>
        <fieldset>
          <legend>New business</legend>
          <div className="grid">
            <label>Name*<br /><input name="name" required /></label>
            <label>Owner<br /><input name="owner_name" /></label>
            <label>Email<br /><input name="email" type="email" /></label>
            <label>Phone<br /><input name="phone" /></label>
            <label>Category<br /><input name="category" /></label>
            <label>Address<br /><input name="address" /></label>
          </div>
          <p style={{ marginBottom: 0 }}><button className="primary">Add to registry</button></p>
        </fieldset>
      </form>
    </>
  );
}
