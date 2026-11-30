/**
 * The small amount of timezone arithmetic Postgres used to do for us with
 * `at time zone`. Plain Intl, no dependency.
 */

function partsIn(d: Date, tz: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short',
  }).formatToParts(d).map((x) => [x.type, x.value]));
  return {
    y: Number(p.year), m: Number(p.month), d: Number(p.day),
    h: Number(p.hour), mi: Number(p.minute), s: Number(p.second), wd: p.weekday as string,
  };
}

/** Milliseconds `tz` is ahead of UTC at instant `d`. */
function offsetMs(d: Date, tz: string): number {
  const p = partsIn(d, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(d.getTime() / 1000) * 1000;
}

/** The instant a wall-clock date + time occurs in `tz` ('2026-10-13', '16:00'). */
export function zonedToUtc(day: string, time: string, tz: string): Date {
  const [y, m, d] = day.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const naive = Date.UTC(y, m - 1, d, h, mi);
  // Second pass corrects for a DST change between the guess and the answer.
  const first = naive - offsetMs(new Date(naive), tz);
  return new Date(naive - offsetMs(new Date(first), tz));
}

/** 'YYYY-MM-DD' for instant `d` as seen in `tz`. */
export function dateIn(d: Date, tz: string): string {
  const p = partsIn(d, tz);
  return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

/** 0 = Sunday, for a 'YYYY-MM-DD' calendar date. */
export function weekdayOf(day: string): number {
  return new Date(`${day}T00:00:00Z`).getUTCDay();
}

/** 'YYYY-MM-DD' `n` days after a calendar date. */
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Postgres to_char() for the handful of patterns the pages use:
 * YYYY MM DD Mon Dy HH24 MI. UTC unless a zone is given, matching to_char on a
 * server running in UTC.
 */
export function toChar(d: Date | null | undefined, pattern: string, tz = 'UTC'): string | null {
  if (!d) return null;
  const p = partsIn(d, tz);
  const two = (n: number) => String(n).padStart(2, '0');
  return pattern.replace(/YYYY|HH24|Mon|Dy|MM|DD|MI/g, (t) => ({
    YYYY: String(p.y), HH24: two(p.h), Mon: MON[p.m - 1], Dy: p.wd,
    MM: two(p.m), DD: two(p.d), MI: two(p.mi),
  })[t]!);
}

/** Whole days between `d` and now, as extract(day from now() - d) did. */
export function daysSince(d: Date): number {
  return Math.floor((Date.now() - d.getTime()) / 86400e3);
}
