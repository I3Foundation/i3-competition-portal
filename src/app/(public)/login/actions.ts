'use server';
import { redirect } from 'next/navigation';
import { withUser } from '@/lib/db';
import { issueLoginToken, LOGIN_LINK_MINUTES } from '@/lib/system';
import { appUrl, sendPortalMail } from '@/lib/mail';
import { signIn } from '@/lib/session';
import { devLoginEnabled } from '@/lib/session-cookie';
import { flash } from '@/lib/flash';

/**
 * Emails a sign-in link. Known, unknown and rate-limited addresses all end on
 * the same "check your email" page, so this form cannot be used to find out
 * who has an account.
 */
export async function requestLink(formData: FormData) {
  const email = String(formData.get('email') ?? '').trim();
  if (!email) flash('/login', 'err', 'Enter your email address.');

  const issued = await withUser(null, (c) => issueLoginToken(c, { email }));
  if (issued) {
    const sent = await sendPortalMail({
      to: issued.email,
      subject: 'Your I³ Portal sign-in link',
      text: [
        `Hi ${issued.fullName},`,
        '',
        `Use this link to sign in to the I³ Portal. It works once and expires in ${LOGIN_LINK_MINUTES} minutes.`,
        '',
        `${appUrl()}/login/verify?token=${issued.token}`,
        '',
        "If you didn't ask for this, you can ignore this email.",
      ].join('\n'),
    });
    // Logged, not shown: the response must not differ for known addresses.
    if (!sent.ok) console.error('[login] sign-in email failed', sent.error);
  }
  redirect('/login?sent=1');
}

/** The local-only account picker. Re-checked here: an action is its own endpoint. */
export async function pick(formData: FormData) {
  if (!devLoginEnabled()) redirect('/login');
  await signIn(String(formData.get('id')));
  redirect('/');
}
