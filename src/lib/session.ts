import 'server-only';
import { cache } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { type Role, withUser } from './db';
import { table } from './authz';
import { SESSION_DAYS, decodeSession, encodeSession } from './session-cookie';

const COOKIE = 'i3_session';

/**
 * Sessions. People sign in with a one-time emailed link (src/app/(public)/login);
 * that sets a signed, expiring cookie (src/lib/session-cookie.ts) holding their
 * profile id. Everything else in the app depends only on currentUser().
 */

export async function sessionUserId(): Promise<string | null> {
  return decodeSession((await cookies()).get(COOKIE)?.value);
}

/** Starts a session. Call only after proving who this is (a consumed login token). */
export async function signIn(profileId: string) {
  (await cookies()).set(COOKIE, encodeSession(profileId), {
    httpOnly: true, sameSite: 'lax', path: '/',
    secure: process.env.NODE_ENV === 'production',
    maxAge: SESSION_DAYS * 86400,
  });
}

export async function signOut() {
  (await cookies()).delete(COOKIE);
}

export type CurrentUser = {
  id: string; email: string; full_name: string;
  role: 'student' | 'mentor' | 'admin';
  team_id: string | null; team_name: string | null;
};

/**
 * The signed-in user, or null. Cached per request, so the layout, the page and
 * an action can all call it without each opening its own transaction.
 */
export const currentUser = cache(async (): Promise<CurrentUser | null> => {
  const id = await sessionUserId();
  if (!id) return null;
  return withUser(id, async (c) => {
    // c.user is resolved by withUser: role, and the team in the active season.
    if (!c.user) return null;
    const p = await table(c, 'profiles').findOne({ _id: id });
    if (!p) return null;
    const team = c.user.teamId ? await table(c, 'teams').findOne({ _id: c.user.teamId }) : null;
    return {
      id: p._id, email: p.email, full_name: p.full_name, role: p.role,
      team_id: team?._id ?? null, team_name: team?.name ?? null,
    };
  });
});

/** The signed-in user, or a redirect to /login. Use in every page and action. */
export async function requireUser(): Promise<CurrentUser> {
  const u = await currentUser();
  if (!u) redirect('/login');
  return u;
}

/**
 * The signed-in user if they hold one of `roles`, otherwise a redirect home.
 *
 * Call this in the page AND in each of its server actions. An action is its
 * own POST endpoint: a layout or page check never runs for it.
 */
export async function requireRole(...roles: Role[]): Promise<CurrentUser> {
  const u = await requireUser();
  if (!roles.includes(u.role)) redirect('/');
  return u;
}
