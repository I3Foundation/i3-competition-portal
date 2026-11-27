/**
 * Pages reachable without signing in: /login and the /u/<token> opt-out page.
 * No nav and no session lookup, since an opted-out teacher sees this too.
 */
export default function PublicLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <header><strong>I³ Competition</strong></header>
      <main>{children}</main>
    </>
  );
}
