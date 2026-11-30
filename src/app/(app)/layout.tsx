import Link from 'next/link';
import { requireUser } from '@/lib/session';
import { NAV } from '@/lib/nav';
import { signOutAction } from './actions';

/**
 * Every signed-in page. Signed-out visitors are sent to /login here, but each
 * page and action still calls requireUser()/requireRole() itself: actions are
 * separate endpoints, and this layout does not run for them.
 */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();

  return (
    <>
      <header>
        <strong>I³ Portal</strong>
        <nav>
          {NAV[user.role].map((l) => <Link key={l.href} href={l.href}>{l.label}</Link>)}
        </nav>
        <span className="who">
          {user.full_name} · {user.role}
          {user.team_name ? ` · ${user.team_name}` : ''}
          {' · '}
          <form className="inline" action={signOutAction}><button>switch user</button></form>
        </span>
      </header>
      <main>{children}</main>
    </>
  );
}
