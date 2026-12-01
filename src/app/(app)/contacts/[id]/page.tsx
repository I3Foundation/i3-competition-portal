import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Document } from 'mongodb';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { isSuppressed } from '@/lib/system';
import { innerJoin, leftJoin } from '@/lib/queries';
import { toChar } from '@/lib/tz';
import { requireUser } from '@/lib/session';
import { Flash } from '@/components/Flash';
import { Badge, Card, PageHeader, StatusBadge } from '@/components/ui';
import { lift } from './actions';

export const dynamic = 'force-dynamic';

type Contact = {
  id: string; full_name: string | null; email: string | null; phone: string | null;
  role_title: string | null; kind: string; notes: string | null;
  unsubscribe_token: string; school: string; org_kind: string;
  suppressed: boolean;
};
type Sup = {
  id: string; reason: string; channel: string; blocks: boolean;
  comment: string | null; source: string | null; created_at: string;
  created_by_name: string | null; lifted_at: string | null; lifted_by_name: string | null;
};
type Event = {
  id: string; kind: string; detail: Record<string, unknown>;
  actor: string | null; created_at: string;
};

export default async function ContactPage({
  params, searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ msg?: string; err?: string }>;
}) {
  const user = await requireUser();
  const { id } = await params;
  const { msg, err } = await searchParams;

  const data = await withUser(user.id, async (c) => {
    // Returns nothing if the contacts policy hides this contact from the caller.
    const [ct] = await table(c, 'contacts').aggregate<Document>([
      { $match: { _id: id } }, ...innerJoin('organizations', 'organization_id', 'o'),
    ]);
    if (!ct) return null;
    const contact: Contact = {
      id: ct._id, full_name: ct.full_name ?? null, email: ct.email ?? null, phone: ct.phone ?? null,
      role_title: ct.role_title ?? null, kind: ct.kind, notes: ct.notes ?? null,
      unsubscribe_token: ct.unsubscribe_token, school: ct.o.name, org_kind: ct.o.kind,
      suppressed: await isSuppressed(c, ct._id),
    };

    return {
      contact,
      sups: (await table(c, 'suppressions').aggregate<Document>([
        { $match: { contact_id: id } },
        ...leftJoin('profiles', 'created_by', 'p'),
        ...leftJoin('profiles', 'lifted_by', 'lp'),
        { $sort: { created_at: -1 } },
      ])).map((x): Sup => ({
        id: x._id, reason: x.reason, channel: x.channel, blocks: x.blocks,
        comment: x.comment ?? null, source: x.source ?? null,
        created_at: toChar(x.created_at, 'YYYY-MM-DD HH24:MI')!,
        created_by_name: x.p?.full_name ?? null,
        lifted_at: toChar(x.lifted_at, 'YYYY-MM-DD HH24:MI'),
        lifted_by_name: x.lp?.full_name ?? null,
      })),
      events: (await table(c, 'contact_events').aggregate<Document>([
        { $match: { contact_id: id } },
        ...leftJoin('profiles', 'actor_id', 'p'),
        { $sort: { created_at: -1, _id: -1 } },
      ])).map((e): Event => ({
        id: e._id, kind: e.kind, detail: e.detail, actor: e.p?.full_name ?? null,
        created_at: toChar(e.created_at, 'YYYY-MM-DD HH24:MI')!,
      })),
    };
  });
  if (!data) notFound();
  const { contact, sups, events } = data;

  return (
    <>
      <PageHeader
        title={<>{contact.full_name ?? 'Unnamed contact'}{' '}
          {contact.suppressed ? <Badge tone="red">do not email</Badge> : <Badge tone="green">emailable</Badge>}</>}
        right={
          <span className="row">
            {!contact.suppressed && contact.email && (
              <Link className="btn primary" href={`/outreach/new?contact=${contact.id}`}>Write email</Link>
            )}
            <Link className="btn" href={contact.org_kind === 'school' ? '/admin/recruiting' : '/businesses'}>← Back</Link>
          </span>
        }>
        {contact.school} · {contact.role_title ?? contact.kind.replace('_', ' ')}
        {contact.email ? ` · ${contact.email}` : ''}
        {contact.phone ? ` · ${contact.phone}` : ''}
      </PageHeader>
      <Flash msg={msg} err={err} />
      {contact.notes && <Card title="Notes"><p style={{ margin: 0 }}>{contact.notes}</p></Card>}

      <h2>Suppression history</h2>
      <p className="hint">
        Append-only. Rows are never overwritten, so the reason and date of every
        block survive — including ones that were later lifted.
      </p>
      {sups.length === 0 ? <p className="empty">No suppressions.</p> : (
        <table>
          <thead><tr><th>Reason</th><th>Blocks?</th><th>When</th>
                     <th>By</th><th>Comment</th><th /></tr></thead>
          <tbody>
            {sups.map((s) => (
              <tr key={s.id} className={s.lifted_at ? undefined : 'mine'}>
                <td><StatusBadge status={s.reason} /><br />
                    <span className="hint">{s.channel}{s.source ? ` · ${s.source}` : ''}</span></td>
                <td>{s.blocks ? 'yes' : <span className="hint">no — still reachable</span>}</td>
                <td>{s.created_at}
                    {s.lifted_at && <><br /><span className="hint">lifted {s.lifted_at}</span></>}</td>
                <td>{s.created_by_name ?? <span className="hint">recipient</span>}
                    {s.lifted_by_name && <><br /><span className="hint">by {s.lifted_by_name}</span></>}</td>
                <td>{s.comment ?? ''}</td>
                <td>
                  {user.role === 'admin' && !s.lifted_at && s.reason !== 'unsubscribed' && (
                    <form className="inline" action={lift}>
                      <input type="hidden" name="sup_id" value={s.id} />
                      <input type="hidden" name="contact_id" value={contact.id} />
                      <button>Lift</button>
                    </form>
                  )}
                  {s.reason === 'unsubscribed' && (
                    <span className="hint">cannot be lifted</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h2>Timeline</h2>
      {events.length === 0 ? <p className="empty">Nothing recorded.</p> : (
        <ol className="timeline">
          {events.map((e) => (
            <li key={e.id}>
              <strong>{e.kind.replace(/_/g, ' ')}</strong>{' '}
              <span className="hint">
                {e.created_at} · {e.actor ?? 'system / recipient'}
                {Object.keys(e.detail).length > 0 && ` · ${JSON.stringify(e.detail)}`}
              </span>
            </li>
          ))}
        </ol>
      )}

      {user.role === 'admin' && (
        <>
          <h2>Opt-out link</h2>
          <p className="hint">
            Goes in the <code>List-Unsubscribe</code> header and the footer of
            every email sent to this contact in Phase 2a.
          </p>
          <p><code>/u/{contact.unsubscribe_token}</code></p>
        </>
      )}

    </>
  );
}
