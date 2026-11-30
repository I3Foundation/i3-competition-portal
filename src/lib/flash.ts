import { redirect } from 'next/navigation';

/**
 * Redirects to `path` with a one-line message for <Flash> to show:
 * 'msg' for success, 'err' for a problem. `path` may already have a query.
 */
export function flash(path: string, kind: 'msg' | 'err', text: string): never {
  redirect(`${path}${path.includes('?') ? '&' : '?'}${kind}=${encodeURIComponent(text)}`);
}
