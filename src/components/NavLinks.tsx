'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

/**
 * Header or tab links with the current one highlighted. A link is active on
 * its own path and below it, except "/" and any `exact` link, which must match
 * exactly (so Overview is not lit up on every admin tab).
 */
export function NavLinks({ links, className, exact = [] }: {
  links: { href: string; label: string }[]; className?: string; exact?: string[];
}) {
  const path = usePathname();
  const isActive = (href: string) =>
    href === '/' || exact.includes(href) ? path === href : path === href || path.startsWith(`${href}/`);
  return (
    <nav className={className}>
      {links.map((l) => (
        <Link key={l.href} href={l.href} className={isActive(l.href) ? 'active' : undefined}
          aria-current={isActive(l.href) ? 'page' : undefined}>
          {l.label}
        </Link>
      ))}
    </nav>
  );
}
