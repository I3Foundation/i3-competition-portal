/**
 * Whether a teacher belongs in the follow-up queue: never contacted, or
 * contacted before `cutoff` (ms) with no reply. Blocked addresses are left out,
 * because they can never be actioned. Soft bounces deliberately stay in: a
 * full mailbox is not a dead address. An unsent draft is still waiting on us,
 * so it stays in too.
 *
 * `t` is the contact's latest thread, as added by `latestThread` in queries.ts.
 */
export function needsFollowUp(
  contact: { _id: string; t?: { status: string; last_activity_at: Date } | null },
  blocked: Set<string>,
  cutoff: number,
): boolean {
  if (blocked.has(contact._id)) return false;
  const t = contact.t;
  return !t || t.status === 'draft'
    || (['sent', 'no_response'].includes(t.status) && t.last_activity_at.getTime() < cutoff);
}
