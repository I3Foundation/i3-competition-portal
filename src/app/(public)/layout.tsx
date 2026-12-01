import { ThemeToggle } from '@/components/ThemeToggle';

/**
 * Pages reachable without signing in: /login and the /u/<token> opt-out page.
 * No nav and no session lookup, since an opted-out teacher sees this too.
 */
export default function PublicLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <header className="appbar">
        <span className="brand"><span className="brand-mark">I³</span>Competition</span>
        <div className="who"><ThemeToggle /></div>
      </header>
      <main className="auth-wrap">{children}</main>
    </>
  );
}
