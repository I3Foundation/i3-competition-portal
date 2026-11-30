import type { Document } from 'mongodb';

/**
 * Aggregation pipelines shared by more than one page. Run them through
 * table(...).aggregate(), which adds each joined collection's read policy.
 */

/** Joins `localField` to another collection as a single object or null (a SQL left join). */
export function leftJoin(from: string, localField: string, as: string, foreignField = '_id'): Document[] {
  return [
    { $lookup: { from, localField, foreignField, as } },
    { $set: { [as]: { $first: `$${as}` } } },
  ];
}

/** Joins `localField` to one row of another collection, dropping rows with no match (a SQL inner join). */
export function innerJoin(from: string, localField: string, as: string, foreignField = '_id'): Document[] {
  return [
    { $lookup: { from, localField, foreignField, as } },
    { $unwind: `$${as}` },
  ];
}

/**
 * Adds `t`: the contact's most recent outreach thread, or null. The old
 * `left join lateral (... order by last_activity_at desc limit 1)`.
 */
export const latestThread: Document[] = [
  { $lookup: {
    from: 'outreach_threads', localField: '_id', foreignField: 'contact_id', as: 't',
    pipeline: [{ $sort: { last_activity_at: -1 } }, { $limit: 1 }],
  } },
  { $set: { t: { $first: '$t' } } },
];

/** Postgres sorted enums by declaration order, not alphabetically. */
export function byEnumOrder<T>(rows: T[], order: readonly string[], key: (r: T) => string): T[] {
  return [...rows].sort((a, b) => order.indexOf(key(a)) - order.indexOf(key(b)));
}

/**
 * Every profile with its team, ordered admins, mentors, then students; within
 * that by team (no team first) when `byTeam`, then by name.
 */
export const peopleWithTeams = (byTeam = true): Document[] => [
  { $lookup: { from: 'team_members', localField: '_id', foreignField: 'profile_id', as: 'tm' } },
  { $unwind: { path: '$tm', preserveNullAndEmptyArrays: true } },
  ...leftJoin('teams', 'tm.team_id', 't'),
  { $set: {
    role_order: { $indexOfArray: [['admin', 'mentor', 'student'], '$role'] },
    team_name: { $ifNull: ['$t.name', null] },
  } },
  { $sort: byTeam ? { role_order: 1, team_name: 1, full_name: 1 } : { role_order: 1, full_name: 1 } },
  { $project: { id: '$_id', full_name: 1, email: 1, role: 1, team_name: 1 } },
];
