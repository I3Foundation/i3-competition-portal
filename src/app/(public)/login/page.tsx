import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { peopleWithTeams } from '@/lib/queries';
import { devLoginEnabled } from '@/lib/session-cookie';
import { googleEnabled } from '@/lib/google';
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
            {googleEnabled() && (
              <>
                <a className="btn" href="/api/auth/google/start"
                  style={{ width: '100%', justifyContent: 'center', padding: '.55rem' }}>
                  <GoogleMark /> Continue with Google
                </a>
                <div className="divider">or get a link by email</div>
              </>
            )}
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

/** Google's four-colour G, drawn inline so there is no external image to load. */
function GoogleMark() {
  return (
    <svg width="16" height="16" viewBox="0 0 48 48" aria-hidden>
      <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9 3.6l6.7-6.7C35.6 2.4 30.2 0 24 0 14.6 0 6.6 5.4 2.7 13.3l7.8 6C12.4 13.6 17.7 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.2 5.6c4.2-3.9 7.1-9.6 7.1-17z" />
      <path fill="#FBBC05" d="M10.5 28.7c-.5-1.4-.8-3-.8-4.7s.3-3.3.8-4.7l-7.8-6C1 16.6 0 20.2 0 24s1 7.4 2.7 10.7l7.8-6z" />
      <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.8-5.8l-7.2-5.6c-2 1.4-4.7 2.3-8.6 2.3-6.3 0-11.6-4.1-13.5-9.8l-7.8 6C6.6 42.6 14.6 48 24 48z" />
    </svg>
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
