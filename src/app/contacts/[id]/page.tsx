import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import type { Document } from 'mongodb';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { isValidationError } from '@/lib/schema';
import { isSuppressed } from '@/lib/system';
import { innerJoin, leftJoin } from '@/lib/queries';
import { toChar } from '@/lib/tz';
import { currentUser } from '@/lib/session';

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
  const user = await currentUser();
  if (!user) redirect('/login');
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

  async function lift(formData: FormData) {
    'use server';
    const u = await currentUser();
    if (u?.role !== 'admin') redirect('/');
    const supId = String(formData.get('sup_id'));
    const contactId = String(formData.get('contact_id'));
    try {
      await withUser(u.id, (c) =>
        table(c, 'suppressions').update({ _id: supId }, { $set: { lifted_at: new Date(), lifted_by: u.id } }));
    } catch (e: unknown) {
      // Validation failure = unsubscribe_is_final. An opt-out is the recipient's call.
      redirect(`/contacts/${contactId}?err=` + encodeURIComponent(
        isValidationError(e)
          ? 'An unsubscribe cannot be lifted. Only the recipient can ask to be re-added.'
          : 'Could not lift that suppression.'));
    }
    await withUser(u.id, (c) => table(c, 'contact_events').insert({
      contact_id: contactId, kind: 'lifted', actor_id: u.id, detail: { suppression_id: supId },
    }));
    redirect(`/contacts/${contactId}?msg=` + encodeURIComponent('Suppression lifted.'));
  }

  return (
    <>
      <h1>{contact.full_name ?? <span className="empty">unnamed contact</span>}</h1>
      <p className="hint">
        {contact.school} · {contact.role_title ?? contact.kind.replace('_', ' ')}
        {contact.email ? ` · ${contact.email}` : ''}
        {contact.phone ? ` · ${contact.phone}` : ''}
      </p>
      {err && <p className="err">{err}</p>}
      {msg && <p className="hint"><strong>{msg}</strong></p>}

      <p>
        {contact.suppressed
          ? <strong>We may not email this contact.</strong>
          : 'Emailable.'}
      </p>
      {contact.notes && <p className="hint">Notes: {contact.notes}</p>}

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
                <td>{s.reason.replace(/_/g, ' ')}<br />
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
        <ul className="plain">
          {events.map((e) => (
            <li key={e.id}>
              <strong>{e.kind}</strong>{' '}
              <span className="hint">
                {e.created_at} · {e.actor ?? 'system / recipient'}
                {Object.keys(e.detail).length > 0 && ` · ${JSON.stringify(e.detail)}`}
              </span>
            </li>
          ))}
        </ul>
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

      <p>
        <Link href={contact.org_kind === 'school' ? '/recruiting' : '/businesses'}>
          ← Back
        </Link>
      </p>
    </>
  );
}
