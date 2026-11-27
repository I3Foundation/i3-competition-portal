import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Document } from 'mongodb';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { isSuppressed } from '@/lib/system';
import { innerJoin, leftJoin } from '@/lib/queries';
import { toChar } from '@/lib/tz';
import { requireUser } from '@/lib/session';
import { transportName, replyToFor } from '@/lib/mail';
import { Flash, SuppressedNotice } from '@/components/Flash';
import { followUp, logReplyManually, setStatus } from './actions';

export const dynamic = 'force-dynamic';

const STATUSES = ['draft','sent','replied','interested','declined','no_response','bounced'] as const;

type Thread = {
  id: string; subject: string; status: string; contact_id: string;
  business_name: string; business_email: string | null; sender: string;
  team_name: string | null; reply_token: string; suppressed: boolean;
};
type Msg = {
  id: string; direction: string; from_email: string; to_email: string;
  body_text: string | null; sent_at: string; delivery: string | null;
  error: string | null;
};

export default async function ThreadPage({
  params, searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ msg?: string; err?: string }>;
}) {
  const user = await requireUser();
  const { id } = await params;
  const { msg, err } = await searchParams;

  const data = await withUser(user.id, async (c) => {
    // Returns nothing for another team's thread -- the policy, not a check here.
    const [r] = await table(c, 'outreach_threads').aggregate<Document>([
      { $match: { _id: id } },
      ...innerJoin('contacts', 'contact_id', 'ct'),
      ...innerJoin('organizations', 'ct.organization_id', 'o'),
      ...innerJoin('profiles', 'sender_id', 'p'),
      ...leftJoin('teams', 'team_id', 'tm'),
    ]);
    if (!r) return null;
    const t: Thread = {
      id: r._id, subject: r.subject, status: r.status, contact_id: r.contact_id,
      reply_token: r.reply_token, business_name: r.o.name, business_email: r.ct.email ?? null,
      sender: r.p.full_name, team_name: r.tm?.name ?? null,
      suppressed: await isSuppressed(c, r.contact_id),
    };
    const m = (await table(c, 'messages').find({ thread_id: id }, { sort: { sent_at: 1 } }))
      .map((x): Msg => ({
        id: x._id, direction: x.direction, from_email: x.from_email, to_email: x.to_email,
        body_text: x.body_text ?? null, delivery: x.delivery ?? null, error: x.error ?? null,
        sent_at: toChar(x.sent_at, 'Mon DD, HH24:MI')!,
      }));
    return { t, m };
  });
  if (!data) notFound();
  const { t, m } = data;

  return (
    <>
      <h1>{t.subject}</h1>
      <p className="hint">
        {t.business_name} · {t.business_email ?? 'no email'} · {t.sender}
        {t.team_name ? ` (${t.team_name})` : ' (recruiting)'}
        {' · '}<a href={`/contacts/${t.contact_id}`}>contact timeline</a>
      </p>
      <Flash msg={msg} err={err} />
      {m.some((x) => x.delivery === 'external')
        ? (
          <p className="err">
            This thread includes mail sent from a personal account. Those replies
            go to that inbox, <strong>not here</strong> — record them below so the
            team can see them. Anything sent from the portal still lands
            automatically.
          </p>
        )
        : (
          <p className="hint">
            Replies come back to <code>{replyToFor(t.reply_token)}</code> and are
            attached automatically.
          </p>
        )}

      <form action={setStatus}>
        <input type="hidden" name="thread_id" value={t.id} />
        <label>Status{' '}
          <select name="status" defaultValue={t.status}>
            {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>{' '}
        <button>Update</button>
      </form>

      <h2>Messages</h2>
      {m.length === 0 ? <p className="empty">Nothing recorded yet.</p> : (
        <ul className="plain">
          {m.map((x) => (
            <li key={x.id}>
              <strong>
                {x.direction === 'inbound'
                  ? '← reply'
                  : x.delivery === 'external' ? '→ sent from own email' : '→ sent'}
              </strong>
              {' '}<span className="hint">
                {x.sent_at} · {x.from_email} → {x.to_email}
                {x.direction === 'outbound' && x.delivery
                  && !['delivered', 'external'].includes(x.delivery)
                  && ` · ${x.delivery}`}
              </span>
              {x.error && <><br /><span className="err">{x.error}</span></>}
              <br />{x.body_text}
            </li>
          ))}
        </ul>
      )}

      <h2>Send a follow-up</h2>
      <p className="hint">
        Goes out on this same thread, so their reply lands here rather than
        starting a new conversation. Most replies come from a follow-up, not the
        first email.
        {transportName() === 'dev'
          && ' Dev transport is active — nothing will actually be emailed.'}
      </p>
      {t.suppressed
        ? <SuppressedNotice />
        : (
          <form action={followUp}>
            <input type="hidden" name="thread_id" value={t.id} />
            <input type="hidden" name="contact_id" value={t.contact_id} />
            <p><label>Subject<br />
              <input name="subject" size={70} required defaultValue={`Re: ${t.subject}`} /></label></p>
            <p><textarea name="body" rows={8} cols={80} required
              placeholder="Just following up in case this got buried..." /></p>
            <p><button>Send follow-up</button></p>
          </form>
        )}

      {m.some((x) => x.delivery === 'external') && (
        <>
          <h2>Log a reply you received yourself</h2>
          <p className="hint">
            Only needed for mail sent from a personal account — portal sends
            capture replies on their own.
          </p>
          <form action={logReplyManually}>
            <input type="hidden" name="thread_id" value={t.id} />
            <p><textarea name="body" rows={5} cols={70}
              placeholder="Paste what they wrote back" /></p>
            <p><button>Save reply</button></p>
          </form>
        </>
      )}

      <p><Link href="/outreach">← All outreach</Link></p>
    </>
  );
}
