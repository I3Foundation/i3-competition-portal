import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * The session cookie's format, kept free of Next.js imports so it can be unit
 * tested. src/lib/session.ts reads and writes the actual cookie.
 *
 *   <profile id>.<expiry, unix seconds>.<HMAC-SHA256 of "id.expiry">
 *
 * The expiry is inside the signature, so it cannot be extended by editing the
 * cookie. A deleted profile is signed out at once anyway: resolveActor() in
 * src/lib/db.ts looks the profile up on every request.
 */

export const SESSION_DAYS = 30;

function secret(): string {
  const s = process.env.SESSION_SECRET;
  if (s) return s;
  // Checked when a cookie is made or read, not at import, so `next build`
  // still works without the secret.
  if (process.env.NODE_ENV === 'production') {
    throw new Error('SESSION_SECRET must be set in production');
  }
  return 'dev-secret-change-me';
}

const sign = (value: string) => createHmac('sha256', secret()).update(value).digest('hex');

export function encodeSession(profileId: string, nowMs = Date.now()): string {
  const exp = Math.floor(nowMs / 1000) + SESSION_DAYS * 86400;
  return `${profileId}.${exp}.${sign(`${profileId}.${exp}`)}`;
}

/** The profile id in a valid, unexpired cookie; otherwise null. */
export function decodeSession(raw: string | undefined, nowMs = Date.now()): string | null {
  if (!raw) return null;
  const parts = raw.split('.');
  if (parts.length !== 3) return null;
  const [id, exp, sig] = parts;
  if (!id || !/^\d+$/.test(exp)) return null;
  const expected = sign(`${id}.${exp}`);
  // Length check first: timingSafeEqual throws on mismatched buffer lengths.
  if (sig.length !== expected.length) return null;
  if (!timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  if (Number(exp) * 1000 <= nowMs) return null;
  return id;
}

/**
 * The pick-any-account picker at /login. Local development only: it signs
 * anyone in as anyone, so it must never be reachable on a deployed site.
 */
export function devLoginEnabled(): boolean {
  return process.env.NODE_ENV !== 'production';
}

export const SESSION_COOKIE = 'i3_session';

/** One definition of the session cookie, for both server actions and route handlers. */
export const sessionCookieOptions = () => ({
  httpOnly: true, sameSite: 'lax' as const, path: '/',
  secure: process.env.NODE_ENV === 'production',
  maxAge: SESSION_DAYS * 86400,
});
