'use client';
import { useActionState } from 'react';
import { makeSignInLink, type LinkState } from './actions';

/** Makes a one-time sign-in link for someone and shows it here to copy. */
export function SignInLinkButton({ profileId, hours }: { profileId: string; hours: number }) {
  const [state, action, pending] = useActionState<LinkState, FormData>(makeSignInLink, null);
  return (
    <form action={action}>
      <input type="hidden" name="profile_id" value={profileId} />
      <button disabled={pending}>Sign-in link</button>
      {state && 'link' in state && (
        <>
          <br />
          <input readOnly size={48} value={state.link} onFocus={(e) => e.currentTarget.select()} />
          <br />
          <span className="hint">Works once, for {hours} hours. Send it to them directly.</span>
        </>
      )}
      {state && 'error' in state && <><br /><span className="err">{state.error}</span></>}
    </form>
  );
}
