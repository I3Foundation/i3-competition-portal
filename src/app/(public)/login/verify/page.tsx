import { confirm } from './actions';

export const dynamic = 'force-dynamic';

/**
 * Where a sign-in link lands. Opening it (GET) signs nobody in: school mail
 * scanners open every link in an email, and would spend the one-time token
 * before the student ever clicked. Only the button's POST does. This is the
 * same reasoning as the opt-out page at /u/<token>.
 */
export default async function Verify(
  { searchParams }: { searchParams: Promise<{ token?: string; bad?: string }> },
) {
  const { token, bad } = await searchParams;

  if (bad || !token) {
    return (
      <div className="auth-card">
        <h1>That link didn&apos;t work</h1>
        <p>
          It may have expired, already been used, or been cut short by your
          email app. Sign-in links work once.
        </p>
        <p><a href="/login">Get a new link</a></p>
      </div>
    );
  }

  return (
    <div className="auth-card">
      <h1>Sign in to the I³ Portal</h1>
      <form action={confirm}>
        <input type="hidden" name="token" value={token} />
        <p><button className="primary">Sign me in</button></p>
      </form>
    </div>
  );
}
