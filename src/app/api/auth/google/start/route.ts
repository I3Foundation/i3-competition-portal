import { NextResponse } from 'next/server';
import { appUrl } from '@/lib/mail';
import { OAUTH_COOKIE, OAUTH_COOKIE_SECONDS, authUrl, googleEnabled, startFlow } from '@/lib/google';

export const dynamic = 'force-dynamic';

/** Sends the browser to Google's account chooser. */
export async function GET() {
  if (!googleEnabled()) return NextResponse.redirect(`${appUrl()}/login`);
  const flow = startFlow();
  const res = NextResponse.redirect(authUrl({
    clientId: process.env.GOOGLE_CLIENT_ID!, redirectUri: `${appUrl()}/api/auth/google/callback`,
    state: flow.state, challenge: flow.challenge,
  }));
  res.cookies.set(OAUTH_COOKIE, flow.cookie, {
    httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production',
    path: '/api/auth/google', maxAge: OAUTH_COOKIE_SECONDS,
  });
  return res;
}
