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
        <div className="stack" style={{ marginTop: '.4rem' }}>
          <div className="field-row">
            <input readOnly size={40} value={state.link} onFocus={(e) => e.currentTarget.select()} />
            <button type="button" className="sm" onClick={() => navigator.clipboard?.writeText(state.link)}>Copy</button>
          </div>
          <span className="hint">Works once, for {hours} hours. Send it to them directly.</span>
        </div>
      )}
      {state && 'error' in state && <div className="flash bad" style={{ marginTop: '.4rem' }}>{state.error}</div>}
    </form>
  );
}
