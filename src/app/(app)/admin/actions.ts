'use server';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { ENUMS, isDuplicate } from '@/lib/schema';
import { activeSeasonId, issueLoginToken } from '@/lib/system';
import { appUrl } from '@/lib/mail';
import { requireRole } from '@/lib/session';
import { flash } from '@/lib/flash';

/** Creates an account. Sign-in is invite-only: nobody can sign in without one. */
export async function addPerson(formData: FormData) {
  const u = await requireRole('admin');
  const fullName = String(formData.get('full_name') ?? '').trim();
  const email = String(formData.get('email') ?? '').trim();
  const role = String(formData.get('role') ?? '');
  if (!fullName || !email) flash('/admin', 'err', 'Name and email are both required.');
  if (!(ENUMS.user_role as readonly string[]).includes(role)) flash('/admin', 'err', 'Pick a role.');
  try {
    await withUser(u.id, async (c) => {
      const p = await table(c, 'profiles').insert({ full_name: fullName, email, role });
      // A mentor without this row is invisible on /mentors. Timezone and
      // expertise take their defaults; the mentor edits the rest.
      if (role === 'mentor') await table(c, 'mentor_profiles').insert({ _id: p._id });
    });
  } catch (e: unknown) {
    flash('/admin', 'err', isDuplicate(e)
      ? 'Someone with that email already has an account.'
      : 'Could not add that person.');
  }
  flash('/admin', 'msg', `Added ${fullName}. They can sign in at /login with ${email}.`);
}

export type LinkState = { link: string } | { error: string } | null;

/**
 * A sign-in link for an admin to hand over directly, for someone whose school
 * email filters ours. Returned to the page rather than put in a redirect URL,
 * so the token stays out of browser history.
 */
export async function makeSignInLink(_prev: LinkState, formData: FormData): Promise<LinkState> {
  const u = await requireRole('admin');
  const issued = await withUser(u.id, (c) =>
    issueLoginToken(c, { profileId: String(formData.get('profile_id')) }));
  if (!issued) return { error: 'Too many links for this person just now. Try again in 15 minutes.' };
  return { link: `${appUrl()}/login/verify?token=${issued.token}` };
}

export async function addTeam(formData: FormData) {
  const u = await requireRole('admin');
  const name = String(formData.get('name') ?? '').trim();
  if (!name) flash('/admin', 'err', 'Team name required.');
  try {
    await withUser(u.id, async (c) => table(c, 'teams').insert({
      season_id: await activeSeasonId(c), name,
      school: String(formData.get('school') ?? '').trim() || null,
      team_email: String(formData.get('team_email') ?? '').trim() || null,
    }));
  } catch {
    flash('/admin', 'err', 'A team with that name already exists this season.');
  }
  flash('/admin', 'msg', 'Team added.');
}

export async function assign(formData: FormData) {
  const u = await requireRole('admin');
  const profileId = String(formData.get('profile_id'));
  const teamId = String(formData.get('team_id'));
  try {
    // season_id is copied from the team by table().insert().
    await withUser(u.id, (c) => table(c, 'team_members').insert({ team_id: teamId, profile_id: profileId }));
  } catch (e: unknown) {
    // unique (profile_id, season_id): already on a team this season.
    flash('/admin', 'err', isDuplicate(e)
      ? 'That student is already on a team this season. Remove them first.'
      : 'Could not assign.');
  }
  flash('/admin', 'msg', 'Assigned.');
}
