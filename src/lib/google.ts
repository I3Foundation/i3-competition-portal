import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * "Continue with Google", as an alternative to the emailed link. It is still
 * invite-only: Google only proves which address someone owns, and that
 * address must already belong to a portal profile.
 *
 * Authorization-code flow with PKCE and a state value, both kept in a
 * short-lived HttpOnly cookie. The ID token comes straight back from Google's
 * token endpoint over TLS, which is what lets us read its claims without
 * verifying the signature (OpenID Connect Core 3.1.3.7); every claim that
 * matters is still checked.
 *
 * No Next imports, so it is unit-tested directly.
 */

export const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
export const OAUTH_COOKIE = 'i3_google';
export const OAUTH_COOKIE_SECONDS = 600;

/** The button only appears once both values are configured. */
export const googleEnabled = () => Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);

const b64url = (b: Buffer) => b.toString('base64url');

/** A fresh state and PKCE pair, plus the cookie value that remembers them. */
export function startFlow() {
  const state = b64url(randomBytes(24));
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  return { state, verifier, challenge, cookie: `${state}.${verifier}` };
}

export function authUrl(o: { clientId: string; redirectUri: string; state: string; challenge: string }) {
  const p = new URLSearchParams({
    client_id: o.clientId, redirect_uri: o.redirectUri, response_type: 'code', scope: 'openid email',
    state: o.state, code_challenge: o.challenge, code_challenge_method: 'S256', prompt: 'select_account',
  });
  return `${GOOGLE_AUTH}?${p}`;
}

/** The verifier from the cookie, if the returned state matches it; otherwise null. */
export function checkState(cookie: string | undefined, returnedState: string | null): string | null {
  if (!cookie || !returnedState) return null;
  const [state, verifier] = cookie.split('.');
  if (!state || !verifier || state.length !== returnedState.length) return null;
  return timingSafeEqual(Buffer.from(state), Buffer.from(returnedState)) ? verifier : null;
}

/** The payload of a JWT, unverified. Only for a token received directly from Google. */
export function jwtClaims(idToken: string): Record<string, unknown> | null {
  const part = idToken.split('.')[1];
  if (!part) return null;
  try { return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')); } catch { return null; }
}

/** The verified email address in an ID token's claims, or why it is refused. */
export function checkClaims(
  claims: Record<string, unknown> | null, clientId: string, nowSec = Math.floor(Date.now() / 1000),
): { email: string } | { error: string } {
  if (!claims) return { error: 'bad token' };
  if (claims.iss !== 'https://accounts.google.com' && claims.iss !== 'accounts.google.com') return { error: 'wrong issuer' };
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(clientId)) return { error: 'wrong audience' };
  if (typeof claims.exp !== 'number' || claims.exp < nowSec) return { error: 'expired' };
  if (claims.email_verified !== true && claims.email_verified !== 'true') return { error: 'email not verified' };
  if (typeof claims.email !== 'string' || !claims.email.includes('@')) return { error: 'no email' };
  return { email: claims.email };
}
