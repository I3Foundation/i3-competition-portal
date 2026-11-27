import 'server-only';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { cache } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { type Role, withUser } from './db';
import { table } from './authz';

const COOKIE = 'i3_session';

/**
 * DEV AUTH. Deliberately simple: a signed cookie holding a profile id, plus a
 * user picker at /login. There is no password and no email round-trip, because
 * the point of this build is fast feedback on functionality.
 *
 * Phase 0 proper replaces this with Supabase magic-link auth. The only thing
 * the rest of the app depends on is `currentUser()`, so that swap is contained
 * to this file plus resolveActor() in src/lib/db.ts.
 */
function sign(value: string): string {
  const secret = process.env.SESSION_SECRET ?? 'dev-secret-change-me';
  return createHmac('sha256', secret).update(value).digest('hex');
}

function verify(raw: string | undefined): string | null {
  if (!raw) return null;
  const [id, sig] = raw.split('.');
  if (!id || !sig) return null;
  const expected = sign(id);
  // Length check first: timingSafeEqual throws on mismatched buffer lengths.
  if (sig.length !== expected.length) return null;
  if (!timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  return id;
}

export async function sessionUserId(): Promise<string | null> {
  return verify((await cookies()).get(COOKIE)?.value);
}

export async function signIn(profileId: string) {
  (await cookies()).set(COOKIE, `${profileId}.${sign(profileId)}`, {
    httpOnly: true, sameSite: 'lax', path: '/',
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
