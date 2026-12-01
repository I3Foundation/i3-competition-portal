'use server';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { requireRole } from '@/lib/session';
import { flash } from '@/lib/flash';

const PAGE = '/admin/businesses';

/** Columns an admin may edit in place on the Businesses sheet. */
const FIELDS = ['category', 'notes'] as const;

/** Inline edit of one cell. Blank clears it. */
export async function editBusiness(formData: FormData) {
  const u = await requireRole('admin');
  const field = String(formData.get('field'));
  if (!(FIELDS as readonly string[]).includes(field)) flash(PAGE, 'err', 'That column cannot be edited.');
  const value = String(formData.get('value') ?? '').trim().slice(0, 2000) || null;
  const changed = await withUser(u.id, (c) => table(c, 'organizations').update(
    { _id: String(formData.get('id')), kind: 'business' }, { $set: { [field]: value } }));
  if (!changed.length) flash(PAGE, 'err', 'That business no longer exists.');
  flash(PAGE, 'msg', 'Saved.');
}
