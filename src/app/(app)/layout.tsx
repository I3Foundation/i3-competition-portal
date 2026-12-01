import Link from 'next/link';
import { requireUser } from '@/lib/session';
import { NAV } from '@/lib/nav';
import { NavLinks } from '@/components/NavLinks';
import { ThemeToggle } from '@/components/ThemeToggle';
import { signOutAction } from './actions';

const initials = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('');

/**
 * Every signed-in page. Signed-out visitors are sent to /login here, but each
 * page and action still calls requireUser()/requireRole() itself: actions are
 * separate endpoints, and this layout does not run for them.
 */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();

  return (
    <>
      <header className="appbar">
        <Link href="/" className="brand"><span className="brand-mark">I³</span>Portal</Link>
        <NavLinks links={NAV[user.role]} />
        <div className="who">
          <span className="avatar" aria-hidden>{initials(user.full_name)}</span>
          <span>
            <span className="who-name">{user.full_name}</span><br />
            <span className="who-sub">{user.role}{user.team_name ? ` · ${user.team_name}` : ''}</span>
          </span>
          <ThemeToggle />
          <form className="inline" action={signOutAction}><button className="ghost sm">switch user</button></form>
        </div>
      </header>
      <main>{children}</main>
    </>
  );
}
