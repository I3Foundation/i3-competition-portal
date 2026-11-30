'use server';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { isValidationError } from '@/lib/schema';
import { requireRole } from '@/lib/session';
import { flash } from '@/lib/flash';

export async function lift(formData: FormData) {
  const u = await requireRole('admin');
  const supId = String(formData.get('sup_id'));
  const contactId = String(formData.get('contact_id'));
  try {
    await withUser(u.id, (c) =>
      table(c, 'suppressions').update({ _id: supId }, { $set: { lifted_at: new Date(), lifted_by: u.id } }));
  } catch (e: unknown) {
    // Validation failure = unsubscribe_is_final. An opt-out is the recipient's call.
    flash(`/contacts/${contactId}`, 'err', isValidationError(e)
      ? 'An unsubscribe cannot be lifted. Only the recipient can ask to be re-added.'
      : 'Could not lift that suppression.');
  }
  await withUser(u.id, (c) => table(c, 'contact_events').insert({
    contact_id: contactId, kind: 'lifted', actor_id: u.id, detail: { suppression_id: supId },
  }));
  flash(`/contacts/${contactId}`, 'msg', 'Suppression lifted.');
}
