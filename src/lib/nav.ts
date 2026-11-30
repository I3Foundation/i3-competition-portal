import type { Role } from './db';

/** The header links each role sees. Hiding a link is not access control. */
export const NAV: Record<Role, { href: string; label: string }[]> = {
  student: [
    { href: '/', label: 'Home' },
    { href: '/businesses', label: 'Businesses' },
    { href: '/outreach', label: 'Outreach' },
    { href: '/mentors', label: 'Book a mentor' },
    { href: '/bookings', label: 'Our bookings' },
  ],
  mentor: [
    { href: '/', label: 'Home' },
    { href: '/availability', label: 'My availability' },
    { href: '/bookings', label: 'My bookings' },
  ],
  admin: [
    { href: '/', label: 'Home' },
    { href: '/admin', label: 'Admin' },
    { href: '/admin/recruiting', label: 'Recruiting' },
    { href: '/businesses', label: 'Businesses' },
    { href: '/mentors', label: 'Mentors' },
  ],
};
