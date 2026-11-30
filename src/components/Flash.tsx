/** Shows the message a server action passed back through flash(). */
export function Flash({ msg, err }: { msg?: string; err?: string }) {
  return (
    <>
      {err && <p className="err">{err}</p>}
      {msg && <p className="hint"><strong>{msg}</strong></p>}
    </>
  );
}

/** Shown wherever sending to a suppressed contact is blocked. */
export function SuppressedNotice() {
  return (
    <p className="err">
      This contact is suppressed — unsubscribed, or the address is known
      bad. Sending is blocked.
    </p>
  );
}
