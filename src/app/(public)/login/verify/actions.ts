'use server';
import { redirect } from 'next/navigation';
import { withUser } from '@/lib/db';
import { consumeLoginToken } from '@/lib/system';
import { signIn } from '@/lib/session';

/** The "Sign me in" button. This POST, never the GET, spends the token. */
export async function confirm(formData: FormData) {
  const token = String(formData.get('token') ?? '');
  const profileId = await withUser(null, (c) => consumeLoginToken(c, token));
  if (!profileId) redirect('/login/verify?bad=1');
  await signIn(profileId);
  redirect('/');
}
