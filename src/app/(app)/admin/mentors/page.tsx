import type { Document } from 'mongodb';
import { withUser } from '@/lib/db';
import { table } from '@/lib/authz';
import { innerJoin } from '@/lib/queries';
import { requireRole } from '@/lib/session';
import { DataSheet } from '@/components/DataSheet';
import { Workspace } from '@/components/Workspace';
import { BarList, Card, PageHeader, Stat } from '@/components/ui';

export const dynamic = 'force-dynamic';

export default async function AdminMentors() {
  const user = await requireRole('admin');

  const data = await withUser(user.id, async (c) => {
    const now = new Date();
    const week = new Date(Date.now() + 7 * 86400e3);
    const mentors = await table(c, 'profiles').aggregate<Document>([
      { $match: { role: 'mentor' } },
      ...innerJoin('mentor_profiles', '_id', 'm'),
      { $sort: { full_name: 1 } },
    ]);
    const slots = await table(c, 'slots').find({ starts_at: { $gt: now } });
    const rules = await table(c, 'availability_rules').find({});
    const bookings = await table(c, 'bookings').find({ cancelled_at: null });
    const bookedSlot = new Set(bookings.map((b) => b.slot_id));
    return mentors.map((m) => {
      const mine = slots.filter((s) => s.mentor_id === m._id);
      return {
        id: m._id as string, name: m.full_name as string, email: m.email as string,
        expertise: (m.m.expertise as string[]).join(', ') || null, tz: m.m.timezone as string,
        link: m.m.meeting_link ? 'yes' : 'no',
        rules: rules.filter((r) => r.mentor_id === m._id).length,
        open: mine.filter((s) => s.status === 'open').length,
        openWeek: mine.filter((s) => s.status === 'open' && s.starts_at < week).length,
        booked: mine.filter((s) => bookedSlot.has(s._id)).length,
      };
    });
  });

  const open = data.reduce((n, m) => n + m.open, 0);
  const openWeek = data.reduce((n, m) => n + m.openWeek, 0);
  const booked = data.reduce((n, m) => n + m.booked, 0);
  const idle = data.filter((m) => m.rules === 0).length;

  return (
    <>
      <PageHeader title="Mentors">
        Office-hours coverage. A mentor with no weekly hours publishes no slots, so teams cannot book them.
      </PageHeader>
      <Workspace
        sheet={
          <DataSheet
            storageKey="admin-mentors"
            csvName="mentors"
            defaultSort={{ key: 'name', dir: 'asc' }}
            columns={[
              { key: 'name', label: 'Mentor', sub: 'email' },
              { key: 'expertise', label: 'Expertise' },
              { key: 'rules', label: 'Weekly hours set', kind: 'num' },
              { key: 'open', label: 'Open slots', kind: 'num' },
              { key: 'openWeek', label: 'Open this week', kind: 'num' },
              { key: 'booked', label: 'Upcoming sessions', kind: 'num' },
              { key: 'link', label: 'Meeting link', kind: 'badge' },
              { key: 'tz', label: 'Timezone' },
            ]}
            rows={data.map((m) => ({
              id: m.id,
              cells: { name: m.name, email: m.email, expertise: m.expertise, rules: m.rules, open: m.open,
                openWeek: m.openWeek, booked: m.booked, link: m.link, tz: m.tz },
              tags: [m.rules === 0 ? 'nohours' : 'hours', ...(m.link === 'no' ? ['nolink'] : [])],
              tone: m.rules === 0 ? 'red' : m.open === 0 ? 'amber' : undefined,
            }))}
            chips={[{ tag: 'nohours', label: 'No hours set' }, { tag: 'nolink', label: 'No meeting link' }]}
            empty="No mentors yet. Add one on the People tab."
          />
        }
        summary={
          <>
            <div className="stats two">
              <Stat label="Mentors" value={data.length} hint={idle ? `${idle} without hours` : 'all have hours'}
                tone={idle ? 'amber' : 'green'} />
              <Stat label="Open slots" value={open} hint={`${openWeek} in the next 7 days`} tone="green" />
              <Stat label="Upcoming sessions" value={booked} tone="blue" />
              <Stat label="Booked share" value={open + booked ? `${Math.round((booked / (open + booked)) * 100)}%` : '—'}
                hint="of upcoming slots" tone="violet" />
            </div>
            <Card title="Upcoming sessions by mentor">
              <BarList items={data.map((m) => ({ label: m.name, n: m.booked, tone: 'blue' as const }))} />
            </Card>
          </>
        }
      />
    </>
  );
}
