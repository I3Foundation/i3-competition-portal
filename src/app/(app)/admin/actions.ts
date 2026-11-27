'use server';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { isDuplicate } from '@/lib/schema';
import { activeSeasonId } from '@/lib/system';
import { requireRole } from '@/lib/session';
import { flash } from '@/lib/flash';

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
