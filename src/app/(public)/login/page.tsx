import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { peopleWithTeams } from '@/lib/queries';
import { devLoginEnabled } from '@/lib/session-cookie';
import { LOGIN_LINK_MINUTES } from '@/lib/system';
import { Flash } from '@/components/Flash';
import { StatusBadge } from '@/components/ui';
import { pick, requestLink } from './actions';

export const dynamic = 'force-dynamic';

type Row = { id: string; full_name: string; email: string; role: string; team_name: string | null };

export default async function LoginPage(
  { searchParams }: { searchParams: Promise<{ sent?: string; err?: string }> },
) {
  const { sent, err } = await searchParams;

  return (
    <>
      <div className="auth-card">
        <span className="brand-mark">I³</span>
        <h1>Sign in</h1>
        {sent ? (
          <>
            <p>
              <strong>Check your email.</strong> If that address belongs to a
              portal account, a sign-in link is on its way. It expires
              in {LOGIN_LINK_MINUTES} minutes.
            </p>
            <p className="hint">
              Nothing after a few minutes? Check spam, or ask an organiser for a
              sign-in link. School email filters sometimes hold these back.
            </p>
            <p><a href="/login">Use a different address</a></p>
          </>
        ) : (
          <>
            <p className="hint">Enter the email address the organisers registered for you.</p>
            <Flash err={err} />
            <form action={requestLink}>
              <label htmlFor="email">Email</label>
              <input id="email" name="email" type="email" required autoComplete="email"
                placeholder="you@school.org" />
              <button className="primary">Email me a sign-in link</button>
            </form>
          </>
        )}
      </div>

      {devLoginEnabled() && <DevPicker />}
    </>
  );
}

/** Local development only (see devLoginEnabled). Never rendered in production. */
async function DevPicker() {
  // Read with no session: the profiles read policy allows everyone.
  const people = await withUser(null, (c) => table(c, 'profiles').aggregate<Row>(peopleWithTeams()));
  return (
    <section className="dev-picker">
      <h2>Development sign-in</h2>
      <p className="hint">
        Local only — pick any account to see the portal as they see it. This
        list does not exist on a deployed site.
      </p>
      <table>
        <thead><tr><th>Name</th><th>Role</th><th>Team</th><th /></tr></thead>
        <tbody>
          {people.map((p) => (
            <tr key={p.id}>
              <td>{p.full_name}<br /><span className="hint">{p.email}</span></td>
              <td><StatusBadge status={p.role} /></td>
              <td>{p.team_name ?? <span className="empty">—</span>}</td>
              <td>
                <form action={pick}>
                  <input type="hidden" name="id" value={p.id} />
                  <button>Sign in</button>
                </form>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
