/**
 * Pure layout for the week grid: which columns a stay covers and which lane it
 * sits in. No React, so test/web-grid.spec.ts can pin the arithmetic.
 */

const DAY = 86_400_000;
const t = (s: string) => {
  const [y, m, d] = s.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};
export const addDays = (s: string, n: number) => new Date(t(s) + n * DAY).toISOString().slice(0, 10);
export const daysBetween = (a: string, b: string) => Math.round((t(b) - t(a)) / DAY);
/** 0 = Monday … 6 = Sunday. */
export const weekday = (s: string) => (new Date(t(s)).getUTCDay() + 6) % 7;
export const mondayOf = (s: string) => addDays(s, -weekday(s));
export const days = (start: string, n: number) => Array.from({ length: n }, (_, i) => addDays(start, i));

const WD = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const dayLabel = (s: string) => ({ weekday: WD[weekday(s)], day: Number(s.slice(8, 10)) });
export const monthLabel = (s: string) => `${MONTHS[Number(s.slice(5, 7)) - 1]} ${s.slice(0, 4)}`;
/** "17 Nov 2026", the en-ZA order, without leaning on the browser's locale data. */
export const longDate = (s: string) => `${Number(s.slice(8, 10))} ${MONTHS[Number(s.slice(5, 7)) - 1]} ${s.slice(0, 4)}`;

/** Today where the property is, not where the browser is. */
export function todayIn(timezone: string, now = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  } catch {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  }
}

export interface Span {
  /** First visible night, 0-based column. */
  start: number;
  /** Visible nights. */
  length: number;
  /** The stay began before the window / runs past it: drawn with an open edge. */
  clippedStart: boolean;
  clippedEnd: boolean;
}

/**
 * The columns a stay covers in a window of `n` nights from `windowStart`. A
 * stay is its nights: check-in to the night before check-out. null when it
 * does not touch the window.
 */
export function span(checkIn: string, checkOut: string, windowStart: string, n: number): Span | null {
  const a = daysBetween(windowStart, checkIn);
  const b = daysBetween(windowStart, checkOut);
  if (b <= 0 || a >= n) return null;
  const start = Math.max(0, a);
  const end = Math.min(n, b);
  return { start, length: end - start, clippedStart: a < 0, clippedEnd: b > n };
}

/**
 * Lanes within one room row. Bookings that hold the room never overlap (the
 * database sees to it), but enquiries may sit on the same nights, so each
 * stay takes the first lane free for its nights. Active stays are placed
 * first, so they always get the top lane.
 */
export function lanes<T extends { id: string; checkIn: string; checkOut: string; active: boolean }>(items: T[]): Map<string, number> {
  const order = [...items].sort(
    (x, y) => Number(y.active) - Number(x.active) || x.checkIn.localeCompare(y.checkIn) || x.id.localeCompare(y.id),
  );
  const placed: { lane: number; checkIn: string; checkOut: string }[] = [];
  const out = new Map<string, number>();
  for (const it of order) {
    let lane = 0;
    // Half-open nights: one leaving on the 12th and one arriving on the 12th share a lane.
    while (placed.some((p) => p.lane === lane && p.checkIn < it.checkOut && it.checkIn < p.checkOut)) lane++;
    placed.push({ lane, checkIn: it.checkIn, checkOut: it.checkOut });
    out.set(it.id, lane);
  }
  return out;
}

/** Where a stay lands when dragged so that its first night falls on `newCheckIn`: same length, new dates. */
export const shifted = (checkIn: string, checkOut: string, newCheckIn: string) => ({
  checkIn: newCheckIn,
  checkOut: addDays(newCheckIn, daysBetween(checkIn, checkOut)),
});
