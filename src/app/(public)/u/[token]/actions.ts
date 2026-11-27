'use server';
import { redirect } from 'next/navigation';
import { withUser } from '@/lib/db';
import { unsubscribeByToken } from '@/lib/system';

/** The confirmation button on /u/<token>. Only this POST writes; the GET never does. */
export async function optOut(formData: FormData) {
  const t = String(formData.get('token') ?? '');
  const reason = String(formData.get('reason') ?? '').trim() || null;
  // Runs with no user: the function bypasses policy and is token-scoped.
  const ok = await withUser(null, (c) => unsubscribeByToken(c, t, reason));
  redirect(`/u/${encodeURIComponent(t)}?${ok ? 'done=1' : 'bad=1'}`);
}
