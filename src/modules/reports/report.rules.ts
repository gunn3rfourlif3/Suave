import { addDays, nightsBetween, parseDate } from '../rates/quote.engine';
import { nightCharges, StayPricing } from '../ledger/folio.engine';

/**
 * The reports' arithmetic, pure so test/report-rules.spec.ts can pin it.
 *
 * Definitions, as the industry uses them (STR):
 *  - Available room nights: rooms that existed on the night, less those out
 *    of order and not sold.
 *  - Sold room nights: nights of confirmed, in-house and departed stays.
 *    Holds and enquiries are not sold; no-shows and cancellations are not
 *    occupancy (whatever fee they paid is not room revenue for the night).
 *  - Room revenue: the stay's price spread over its nights exactly as the
 *    folio charges them (`nightCharges`), less VAT and tourism levy. It is
 *    what was sold, so a future night counts before it is slept.
 *  - Occupancy = sold / available; ADR = revenue / priced nights sold;
 *    RevPAR = revenue / available.
 * A stay imported from a channel calendar has no price; its nights count for
 * occupancy and are reported as unpriced, but they are left out of ADR so
 * they do not drag it down. RevPAR is left honest (it under-reads by them).
 */

export const SOLD_STATUSES = ['confirmed', 'checked_in', 'checked_out'];

export interface ReportRoom {
  id: string;
  roomTypeId: string;
  /** Local date the room was removed, if it was. */
  deletedOn: string | null;
}

export interface ReportStay {
  id: string;
  roomId: string;
  roomTypeId: string;
  status: string;
  source: string;
  checkIn: string;
  checkOut: string;
  totalCents: number;
  quote: StayPricing['quote'];
  /** Local dates: when it went on the books, and came off if cancelled. */
  bookedOn: string | null;
  cancelledOn: string | null;
}

/** Out of order from `from` (inclusive) until `to` (exclusive, null = still out). */
export interface OutOfOrderSpan { roomId: string; from: string; to: string | null }

export interface NightRow {
  date: string;
  available: number;
  sold: number;
  unpriced: number;
  revenueCents: number;
}

export interface Totals {
  availableNights: number;
  soldNights: number;
  unpricedNights: number;
  revenueCents: number;
  /** Basis points: 7250 is 72.5%. */
  occupancyBps: number;
  adrCents: number;
  revparCents: number;
}

export const MAX_REPORT_NIGHTS = 366;

/** The room revenue of each night of a stay: price less VAT and levy, as the folio would charge it. */
export function roomRevenueByNight(s: ReportStay, tourismLevyBps: number): Map<string, number> {
  const out = new Map<string, number>();
  for (const c of nightCharges({ checkIn: s.checkIn, checkOut: s.checkOut, totalCents: s.totalCents, quote: s.quote, tourismLevyBps })) {
    out.set(c.date, c.amountCents - c.vatCents - c.levyCents);
  }
  return out;
}

const isOut = (spans: OutOfOrderSpan[], roomId: string, d: string) =>
  spans.some((s) => s.roomId === roomId && s.from <= d && (s.to === null || d < s.to));

export function dates(from: string, to: string): string[] {
  const n = nightsBetween(from, to);
  return Array.from({ length: Math.max(0, n) }, (_, k) => addDays(from, k));
}

/**
 * One row per night of [from, to). A room counts as available on a night
 * unless it had been removed by then or was out of order and empty; a sold
 * night in an out-of-order room still counts as both (the guest was there).
 */
export function nightly(i: {
  from: string; to: string; rooms: ReportRoom[]; stays: ReportStay[]; outOfOrder: OutOfOrderSpan[]; tourismLevyBps: number;
  roomTypeId?: string;
}): NightRow[] {
  const days = dates(i.from, i.to);
  const rooms = i.rooms.filter((r) => !i.roomTypeId || r.roomTypeId === i.roomTypeId);
  const roomIds = new Set(rooms.map((r) => r.id));
  const sold = i.stays.filter((s) => SOLD_STATUSES.includes(s.status) && roomIds.has(s.roomId) && s.checkIn < i.to && i.from < s.checkOut);
  const byNight = new Map<string, Array<{ roomId: string; cents: number; priced: boolean }>>();
  for (const s of sold) {
    const rev = roomRevenueByNight(s, i.tourismLevyBps);
    const priced = s.totalCents > 0;
    for (const [d, cents] of rev) {
      if (d < i.from || d >= i.to) continue;
      const list = byNight.get(d) ?? [];
      list.push({ roomId: s.roomId, cents, priced });
      byNight.set(d, list);
    }
  }
  return days.map((d) => {
    const nights = byNight.get(d) ?? [];
    const occupied = new Set(nights.map((n) => n.roomId));
    const available = rooms.filter((r) => (r.deletedOn === null || d < r.deletedOn) && (occupied.has(r.id) || !isOut(i.outOfOrder, r.id, d))).length;
    return {
      date: d,
      available,
      sold: nights.length,
      unpriced: nights.filter((n) => !n.priced).length,
      revenueCents: nights.reduce((a, n) => a + n.cents, 0),
    };
  });
}

export function totals(rows: NightRow[]): Totals {
  const availableNights = rows.reduce((a, r) => a + r.available, 0);
  const soldNights = rows.reduce((a, r) => a + r.sold, 0);
  const unpricedNights = rows.reduce((a, r) => a + r.unpriced, 0);
  const revenueCents = rows.reduce((a, r) => a + r.revenueCents, 0);
  const priced = soldNights - unpricedNights;
  return {
    availableNights, soldNights, unpricedNights, revenueCents,
    occupancyBps: availableNights ? Math.round((soldNights * 10_000) / availableNights) : 0,
    adrCents: priced ? Math.round(revenueCents / priced) : 0,
    revparCents: availableNights ? Math.round(revenueCents / availableNights) : 0,
  };
}

/** Nights and revenue by where the booking came from (channel mix). */
export function bySource(i: { from: string; to: string; stays: ReportStay[]; tourismLevyBps: number; roomIds: Set<string> }) {
  const out = new Map<string, { source: string; stays: number; nights: number; revenueCents: number }>();
  for (const s of i.stays) {
    if (!SOLD_STATUSES.includes(s.status) || !i.roomIds.has(s.roomId)) continue;
    let nights = 0, cents = 0;
    for (const [d, c] of roomRevenueByNight(s, i.tourismLevyBps)) {
      if (d < i.from || d >= i.to) continue;
      nights++;
      cents += c;
    }
    if (!nights) continue;
    const row = out.get(s.source) ?? { source: s.source, stays: 0, nights: 0, revenueCents: 0 };
    row.stays++;
    row.nights += nights;
    row.revenueCents += cents;
    out.set(s.source, row);
  }
  return [...out.values()].sort((a, b) => b.nights - a.nights || a.source.localeCompare(b.source));
}

// ---- booking pace ----

export interface PacePoint {
  /** Days before the window opens. */
  daysBefore: number;
  asOf: string;
  roomNights: number;
  revenueCents: number;
}

/** Statuses a stay can end in and still have been on the books at some point. */
const BOOKED_STATUSES = ['confirmed', 'checked_in', 'checked_out', 'no_show', 'cancelled'];

/**
 * Whether a stay was on the books at the end of `asOf`: it went on
 * (confirmed, or made, for stays that skipped a hold) on or before that day,
 * and had not come off by then. A hold that never confirmed was never on
 * the books, so `bookedOn` is null for it.
 */
export function onBooks(s: ReportStay, asOf: string): boolean {
  if (!BOOKED_STATUSES.includes(s.status) || !s.bookedOn) return false;
  if (s.bookedOn > asOf) return false;
  return !(s.cancelledOn && s.cancelledOn <= asOf);
}

/**
 * Room nights and revenue inside [from, to) on the books at each of the
 * days before the window opens, up to `lead` days out and never past
 * `today` (the future has not been booked yet). Compared with the same
 * window a year earlier (364 days, so weekdays line up), it shows whether
 * the house is filling faster or slower than last year.
 */
export function pace(i: {
  from: string; to: string; stays: ReportStay[]; tourismLevyBps: number; lead: number; today: string; roomIds: Set<string>;
}): PacePoint[] {
  const nights = i.stays
    .filter((s) => i.roomIds.has(s.roomId))
    .map((s) => {
      let n = 0, cents = 0;
      for (const [d, c] of roomRevenueByNight(s, i.tourismLevyBps)) {
        if (d < i.from || d >= i.to) continue;
        n++;
        cents += c;
      }
      return { s, n, cents };
    })
    .filter((x) => x.n > 0);
  const out: PacePoint[] = [];
  for (let d = i.lead; d >= 0; d--) {
    const asOf = addDays(i.from, -d);
    if (asOf > i.today) break;
    let roomNights = 0, revenueCents = 0;
    for (const x of nights) {
      if (!onBooks(x.s, asOf)) continue;
      roomNights += x.n;
      revenueCents += x.cents;
    }
    out.push({ daysBefore: d, asOf, roomNights, revenueCents });
  }
  return out;
}

/** The same window a year earlier, a whole number of weeks back. */
export const lastYear = (s: string) => addDays(s, -364);

export function rangeProblem(from: string, to: string): string | null {
  if (parseDate(from) === null || parseDate(to) === null) return 'Dates must be real calendar dates.';
  const n = nightsBetween(from, to);
  if (n < 1) return 'The report must end after it starts.';
  if (n > MAX_REPORT_NIGHTS) return `A report covers at most ${MAX_REPORT_NIGHTS} nights.`;
  return null;
}
