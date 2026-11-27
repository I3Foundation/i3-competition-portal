'use server';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { isDuplicate } from '@/lib/schema';
import { activeSeasonId } from '@/lib/system';
import { requireUser } from '@/lib/session';
import { flash } from '@/lib/flash';

const PAGE = '/businesses';

export async function claim(formData: FormData) {
  const u = await requireUser();
  if (!u.team_id) flash(PAGE, 'err', 'You are not on a team.');
  const businessId = String(formData.get('id'));
  try {
    await withUser(u.id, (c) =>
      table(c, 'claims').insert({ organization_id: businessId, team_id: u.team_id, claimed_by: u.id }));
  } catch (e: unknown) {
    // Duplicate key: the partial unique index fired, someone claimed it first.
    flash(PAGE, 'err', isDuplicate(e)
      ? 'Another team claimed that business first. The registry has refreshed.'
      : 'Could not claim that business.');
  }
  flash(PAGE, 'msg', 'Claimed.');
}

export async function release(formData: FormData) {
  const u = await requireUser();
  await withUser(u.id, (c) =>
    table(c, 'claims').update({ organization_id: String(formData.get('id')), status: 'active' },
      { $set: { status: 'released', released_at: new Date() } }));
  flash(PAGE, 'msg', 'Released back to the pool.');
}

export async function addBusiness(formData: FormData) {
  const u = await requireUser();
  const get = (k: string) => {
    const v = String(formData.get(k) ?? '').trim();
    return v === '' ? null : v;
  };
  const name = get('name');
  if (!name) flash(PAGE, 'err', 'Name is required.');
  try {
    await withUser(u.id, async (c) => {
      const org = await table(c, 'organizations').insert({
        season_id: await activeSeasonId(c), kind: 'business', name,
        category: get('category'), address: get('address'), added_by: u.id,
      });
      await table(c, 'contacts').insert({
        organization_id: org._id, kind: 'business_owner', full_name: get('owner_name'),
        email: get('email'), phone: get('phone'), role_title: 'Owner', added_by: u.id,
      });
    });
  } catch (e: unknown) {
    flash(PAGE, 'err', isDuplicate(e)
      ? 'That business name or email is already in the registry.'
      : 'Could not add that business.');
  }
  flash(PAGE, 'msg', 'Added to registry.');
}
