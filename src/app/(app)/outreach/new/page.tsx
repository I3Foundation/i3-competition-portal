import { redirect } from 'next/navigation';
import type { Document } from 'mongodb';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { activeSeasonId, isSuppressed, sendsLastDay } from '@/lib/system';
import { innerJoin } from '@/lib/queries';
import { requireUser } from '@/lib/session';
import { SEND_CAP_PER_DAY } from '@/lib/outreach';
import { renderTemplate, transportName } from '@/lib/mail';
import { composeLinks } from '@/lib/compose';
import { Flash, SuppressedNotice } from '@/components/Flash';
import { markSentExternally, send } from './actions';

export const dynamic = 'force-dynamic';

type Target = {
  id: string; name: string; email: string | null; owner_name: string | null;
  suppressed: boolean; org_kind: string; unsubscribe_token: string;
};
type Tmpl = { id: string; name: string; subject: string; body_text: string };

export default async function Compose(
  { searchParams }: { searchParams: Promise<{ contact?: string; tmpl?: string; err?: string }> },
) {
  const user = await requireUser();
  const { contact, tmpl, err } = await searchParams;
  if (!contact) redirect('/businesses');

  const data = await withUser(user.id, async (c) => {
    const [ct] = await table(c, 'contacts').aggregate<Document>([
      { $match: { _id: contact } }, ...innerJoin('organizations', 'organization_id', 'o'),
    ]);
    if (!ct) return null;
    const target: Target = {
      id: ct._id, name: ct.o.name, email: ct.email ?? null, owner_name: ct.full_name ?? null,
      org_kind: ct.o.kind, unsubscribe_token: ct.unsubscribe_token,
      suppressed: await isSuppressed(c, ct._id),
    };
    return {
      target,
      templates: (await table(c, 'email_templates').find(
        { kind: ct.kind, season_id: await activeSeasonId(c) }, { sort: { name: 1 } }))
        .map((t): Tmpl => ({ id: t._id, name: t.name, subject: t.subject, body_text: t.body_text })),
      used: await sendsLastDay(c, user.team_id, user.id),
    };
  });
  if (!data) redirect('/businesses');
  const { target, templates, used } = data;

  const chosen = templates.find((t) => t.id === tmpl) ?? templates[0];
  const vars = {
    first_name: target.owner_name, org_name: target.name, sender_name: user.full_name,
  };

  const subject = renderTemplate(chosen?.subject ?? '', vars);
  const bodyText = renderTemplate(chosen?.body_text ?? '', vars);
  const links = target.email && !target.suppressed
    ? composeLinks({
        to: target.email, subject, body: bodyText,
        unsubscribeToken: target.unsubscribe_token,
      })
    : null;

  return (
    <>
      <h1>Email {target.name}</h1>
      <p className="hint">
        To: {target.owner_name ? `${target.owner_name} — ` : ''}
        {target.email ?? <span className="empty">no email on file</span>}
        {' · '}{used}/{SEND_CAP_PER_DAY} sends used today
      </p>
      <Flash err={err} />

      {target.suppressed && <SuppressedNotice />}
      {transportName() === 'dev' && (
        <p className="hint">
          <strong>Dev transport.</strong> The full send path runs and is recorded,
          but no email leaves the machine. Set <code>RESEND_API_KEY</code> to send
          for real.
        </p>
      )}

      {templates.length > 1 && (
        <p className="hint">
          Template:{' '}
          {templates.map((t) => (
            <span key={t.id}>
              {t.id === chosen?.id
                ? <strong>{t.name}</strong>
                : <a href={`/outreach/new?contact=${target.id}&tmpl=${t.id}`}>{t.name}</a>}
              {' · '}
            </span>
          ))}
        </p>
      )}

      <fieldset>
        <legend>Message</legend>
        <form action={send} id="portal-send">
          <input type="hidden" name="contact_id" value={target.id} />
          <p>
            <label>Subject<br />
              <input name="subject" size={70} required defaultValue={subject} /></label>
          </p>
          <p>
            <label>Body<br />
              <textarea name="body" rows={16} cols={80} required
                defaultValue={bodyText} /></label>
          </p>
          <p className="hint">
            An unsubscribe footer is appended either way. Edits here apply to
            whichever option you use below.
          </p>
        </form>
      </fieldset>

      <h2>Option 1 — send from the portal</h2>
      <p className="hint">
        Goes out as <em>{user.full_name} (I³ Competition)</em> from our domain.
        Replies come back to a per-thread address and <strong>appear in this
        portal automatically</strong>, and bounces update the suppression list.
        Weaker deliverability into school districts, which filter young sending
        domains hard.
      </p>
      <p>
        <button form="portal-send" disabled={target.suppressed || !target.email}>
          {target.suppressed || !target.email ? 'Cannot send' : 'Send from portal'}
        </button>
      </p>

      <h2>Option 2 — send from your own email</h2>
      <p className="hint">
        Opens your mail app with this message prefilled, sent from your real
        address. <strong>Much better chance of reaching a school inbox</strong> —
        but replies go to <em>your</em> inbox, not the portal, so you will have to
        log them on the thread yourself.
      </p>
      {links === null
        ? <p className="empty">Unavailable — no address, or the contact is suppressed.</p>
        : (
          <>
            {links.tooLong && (
              <p className="err">
                This message is long enough that some mail apps will truncate the
                link. Copy the body from the box above after your mail app opens.
              </p>
            )}
            <p>
              <a href={links.gmail} target="_blank" rel="noreferrer">Open in Gmail</a>
              {' · '}
              <a href={links.mailto}>Open in default mail app</a>
            </p>
            <p className="hint">
              Those links use the template as shown above. If you edited the text,
              paste your version in once your mail app opens.
            </p>
            <form action={markSentExternally}>
              <input type="hidden" name="contact_id" value={target.id} />
              <input type="hidden" name="subject" value={subject} />
              <input type="hidden" name="body" value={bodyText} />
              <p><button>I sent it — record this</button></p>
            </form>
            <p className="hint">
              The portal cannot see your mail app, so this is you telling it the
              email went out.
            </p>
          </>
        )}
    </>
  );
}
