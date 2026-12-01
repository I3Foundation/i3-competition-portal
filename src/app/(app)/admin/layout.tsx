import { requireRole } from '@/lib/session';
import { NavLinks } from '@/components/NavLinks';

const TABS = [
  { href: '/admin', label: 'Overview' },
  { href: '/admin/recruiting', label: 'Recruiting' },
  { href: '/admin/email', label: 'Email' },
  { href: '/admin/templates', label: 'Templates' },
  { href: '/admin/schools', label: 'Schools' },
  { href: '/admin/teams', label: 'Teams' },
  { href: '/admin/people', label: 'People' },
  { href: '/admin/businesses', label: 'Businesses' },
  { href: '/admin/outreach', label: 'Outreach' },
  { href: '/admin/mentors', label: 'Mentors' },
];

/**
 * The admin workspace: a tab per sheet. The role check here only decides what
 * renders; every admin page and action still calls requireRole('admin').
 */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  await requireRole('admin');
  return (
    <div className="admin-shell">
      <NavLinks links={TABS} className="tabs" exact={['/admin']} />
      {children}
    </div>
  );
}
