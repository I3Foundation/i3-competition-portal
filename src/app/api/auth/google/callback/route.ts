import { NextResponse, type NextRequest } from 'next/server';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { appUrl } from '@/lib/mail';
import { SESSION_COOKIE, encodeSession, sessionCookieOptions } from '@/lib/session-cookie';
import { GOOGLE_TOKEN, OAUTH_COOKIE, checkClaims, checkState, googleEnabled, jwtClaims } from '@/lib/google';

export const dynamic = 'force-dynamic';

const fail = (why: string) => {
  const res = NextResponse.redirect(`${appUrl()}/login?err=${encodeURIComponent(why)}`);
  res.cookies.delete({ name: OAUTH_COOKIE, path: '/api/auth/google' });
  return res;
};

/**
 * Google sends the browser back here. Signs in only an address that already
 * has a portal profile: Google proves ownership, the invite list grants access.
 */
export async function GET(req: NextRequest) {
  if (!googleEnabled()) return fail('Google sign-in is not set up.');
  const url = req.nextUrl;
  if (url.searchParams.get('error')) return fail('Google sign-in was cancelled.');
  const verifier = checkState(req.cookies.get(OAUTH_COOKIE)?.value, url.searchParams.get('state'));
  const code = url.searchParams.get('code');
  if (!verifier || !code) return fail('That sign-in attempt expired. Please try again.');

  const clientId = process.env.GOOGLE_CLIENT_ID!;
  const token = await fetch(GOOGLE_TOKEN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code, client_id: clientId, client_secret: process.env.GOOGLE_CLIENT_SECRET!,
      redirect_uri: `${appUrl()}/api/auth/google/callback`, grant_type: 'authorization_code', code_verifier: verifier,
    }),
  }).then((r) => (r.ok ? r.json() : null)).catch(() => null) as { id_token?: string } | null;
  if (!token?.id_token) return fail('Google did not confirm the sign-in. Please try again.');

  const checked = checkClaims(jwtClaims(token.id_token), clientId);
  if ('error' in checked) return fail('Google could not confirm your email address.');

  // profiles is case-insensitive, so Jordan.R@… matches jordan.r@….
  const profile = await withUser(null, (c) => table(c, 'profiles').findOne({ email: checked.email }));
  if (!profile) {
    return fail(`${checked.email} isn't registered for the portal. Ask an organiser to add you, or use the address they registered.`);
  }

  const res = NextResponse.redirect(`${appUrl()}/`);
  res.cookies.set(SESSION_COOKIE, encodeSession(profile._id), sessionCookieOptions());
  res.cookies.delete({ name: OAUTH_COOKIE, path: '/api/auth/google' });
  return res;
}
