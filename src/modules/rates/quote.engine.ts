/**
 * The quote engine: what a stay costs and whether it may be sold, as a pure
 * function of the rates data. No Nest, no TypeORM, no clock unless one is
 * passed in, so the same numbers come out in the admin, on the booking site
 * (Day 14) and in the reservation that records them (Day 6).
 *
 * Money is integer cents. Rates are entered VAT-inclusive, because South
 * African consumer prices must be shown with VAT; the VAT is carved out of the
 * total, never added to it.
 */

export const VAT_BPS = 1500;
export const MAX_NIGHTS = 90;
export const MEAL_PLANS = ['room_only', 'bed_and_breakfast', 'half_board', 'full_board'] as const;
export type MealPlan = (typeof MEAL_PLANS)[number];

export interface PriceRow {
  /** null for the plan's base price, which applies outside every priced season. */
  seasonId: string | null;
  nightlyCents: number;
  /** Guests included in nightlyCents; anyone beyond pays the extra-guest rate. */
  baseOccupancy: number;
  extraAdultCents: number;
  extraChildCents: number;
}

export interface SeasonRule {
  id: string;
  name: string;
  /** Inclusive 'YYYY-MM-DD' nights: a season "1 to 10 Jan" covers the night of the 10th. */
  startDate: string;
  endDate: string;
  priority: number;
  minStay: number | null;
  closedToArrival: boolean;
  closedToDeparture: boolean;
  stopSell: boolean;
}

export interface CancellationTier {
  /** From this many days before arrival… */
  daysBefore: number;
  /** …this share of the stay is charged on cancellation. */
  chargePercent: number;
}

export interface CancellationPolicyRule {
  name: string;
  nonRefundable: boolean;
  tiers: CancellationTier[];
  noShowChargePercent: number;
}

export interface QuoteInput {
  checkIn: string;
  checkOut: string;
  adults: number;
  children: number;
  roomType: { name: string; maxOccupancy: number; maxAdults: number | null; maxChildren: number | null };
  plan: { id: string; name: string; minStay: number; maxStay: number | null; active: boolean };
  /** Prices for this plan and room type only. */
  prices: PriceRow[];
  /** The property's seasons; ones that do not touch the stay are ignored. */
  seasons: SeasonRule[];
  policy: CancellationPolicyRule | null;
  tourismLevyBps: number;
  /** 'YYYY-MM-DD' in the property's timezone. Arrivals in the past are refused when given. */
  today?: string;
}

export interface QuoteNight {
  date: string;
  season: string | null;
  cents: number;
}

export interface CancellationStep {
  /** null means from the moment of booking. */
  from: string | null;
  chargePercent: number;
  chargeCents: number;
}

export interface Quote {
  ratePlanId: string;
  ratePlan: string;
  available: boolean;
  /** Sentences, shown as-is. Empty when available. */
  problems: string[];
  checkIn: string;
  checkOut: string;
  nights: QuoteNight[];
  minStay: number;
  /** VAT-inclusive accommodation. */
  accommodationCents: number;
  /** The VAT inside accommodationCents. */
  vatCents: number;
  /** Charged on top, on accommodation excluding VAT. */
  levyCents: number;
  totalCents: number;
  cancellation: CancellationStep[];
  noShowChargeCents: number;
}

// ---- dates (UTC arithmetic on calendar dates, so DST and server zone never shift a night) ----

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseDate(s: string): number | null {
  const m = ISO.exec(s ?? '');
  if (!m) return null;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  const d = new Date(t);
  // Date.UTC rolls 2026-02-30 over to March; a real date round-trips.
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? t : null;
}

const DAY = 86_400_000;
export const isoDate = (t: number) => new Date(t).toISOString().slice(0, 10);
export const addDays = (s: string, n: number) => isoDate(parseDate(s)! + n * DAY);
export const nightsBetween = (a: string, b: string) => Math.round((parseDate(b)! - parseDate(a)!) / DAY);

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** en-ZA style "24 Dec 2026", built by hand so it never depends on the server's ICU data. */
export function formatDate(s: string): string {
  const m = ISO.exec(s);
  return m ? `${+m[3]} ${MONTHS[+m[2] - 1]} ${m[1]}` : s;
}

const covers = (s: SeasonRule, date: string) => s.startDate <= date && date <= s.endDate;

/** Highest priority first; on a tie the shorter season is the more specific one. */
function byPrecedence(a: SeasonRule, b: SeasonRule): number {
  if (a.priority !== b.priority) return b.priority - a.priority;
  const len = (s: SeasonRule) => nightsBetween(s.startDate, s.endDate);
  if (len(a) !== len(b)) return len(a) - len(b);
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

// ---- pricing ----

/**
 * One night for a party. Guests fill the included places adults first, so a
 * child only pays the child supplement when the adults have used them up.
 */
export function nightPrice(p: PriceRow, adults: number, children: number): number {
  const extraAdults = Math.max(0, adults - p.baseOccupancy);
  const placesLeft = Math.max(0, p.baseOccupancy - adults);
  const extraChildren = Math.max(0, children - placesLeft);
  return p.nightlyCents + extraAdults * p.extraAdultCents + extraChildren * p.extraChildCents;
}

/** VAT inside a VAT-inclusive amount, rounded to the cent. */
export const vatInside = (inclusiveCents: number, bps = VAT_BPS) =>
  inclusiveCents - Math.round((inclusiveCents * 10_000) / (10_000 + bps));

const pct = (cents: number, percent: number) => Math.round((cents * percent) / 100);

/**
 * The cancellation charges as dated steps. Tiers count days before the
 * arrival date; before the earliest tier, cancelling is free.
 */
export function cancellationSchedule(
  policy: CancellationPolicyRule | null, checkIn: string, totalCents: number,
): CancellationStep[] {
  if (!policy) return [{ from: null, chargePercent: 0, chargeCents: 0 }];
  if (policy.nonRefundable) return [{ from: null, chargePercent: 100, chargeCents: totalCents }];
  const tiers = [...policy.tiers].sort((a, b) => b.daysBefore - a.daysBefore);
  const steps: CancellationStep[] = [];
  if (!tiers.length || tiers[0].chargePercent > 0) steps.push({ from: null, chargePercent: 0, chargeCents: 0 });
  for (const t of tiers) {
    steps.push({ from: addDays(checkIn, -t.daysBefore), chargePercent: t.chargePercent, chargeCents: pct(totalCents, t.chargePercent) });
  }
  return steps;
}

/** Problems an owner must fix before a cancellation policy is saved. */
export function policyProblems(p: { nonRefundable: boolean; tiers: CancellationTier[]; noShowChargePercent: number }): string[] {
  const out: string[] = [];
  const ok = (n: number, lo: number, hi: number) => Number.isInteger(n) && n >= lo && n <= hi;
  if (!ok(p.noShowChargePercent, 0, 100)) out.push('The no-show charge must be a whole percentage from 0 to 100.');
  if (p.nonRefundable) return out;
  const seen = new Set<number>();
  for (const t of p.tiers) {
    if (!ok(t.daysBefore, 0, 365)) out.push('Days before arrival must be a whole number from 0 to 365.');
    if (!ok(t.chargePercent, 0, 100)) out.push('Each charge must be a whole percentage from 0 to 100.');
    if (seen.has(t.daysBefore)) out.push(`Two steps start ${t.daysBefore} days before arrival.`);
    seen.add(t.daysBefore);
  }
  // Cancelling later must never cost less than cancelling earlier.
  const sorted = [...p.tiers].sort((a, b) => b.daysBefore - a.daysBefore);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].chargePercent < sorted[i - 1].chargePercent) {
      out.push('Charges must rise, or stay level, as arrival gets closer.');
      break;
    }
  }
  return [...new Set(out)];
}

/**
 * The quote for one rate plan. Always returns the figures it could work out,
 * with `available: false` and the reasons when the stay cannot be sold, so the
 * front desk sees why rather than a blank.
 */
export function quote(i: QuoteInput): Quote {
  const problems: string[] = [];
  const result = (extra: Partial<Quote>): Quote => ({
    ratePlanId: i.plan.id, ratePlan: i.plan.name, available: false, problems, checkIn: i.checkIn, checkOut: i.checkOut,
    nights: [], minStay: i.plan.minStay, accommodationCents: 0, vatCents: 0, levyCents: 0, totalCents: 0,
    cancellation: [], noShowChargeCents: 0, ...extra,
  });

  if (parseDate(i.checkIn) === null || parseDate(i.checkOut) === null) {
    problems.push('Dates must be real calendar dates, written YYYY-MM-DD.');
    return result({});
  }
  const n = nightsBetween(i.checkIn, i.checkOut);
  if (n < 1) {
    problems.push('Check-out must be after check-in.');
    return result({});
  }
  if (n > MAX_NIGHTS) {
    problems.push(`A stay can be at most ${MAX_NIGHTS} nights.`);
    return result({});
  }
  if (i.today && i.checkIn < i.today) problems.push('Arrival is in the past.');
  if (!i.plan.active) problems.push(`${i.plan.name} is not on sale.`);

  // Occupancy, against the room type's caps.
  const { roomType: rt } = i;
  if (!Number.isInteger(i.adults) || i.adults < 1) problems.push('At least one adult must stay.');
  if (!Number.isInteger(i.children) || i.children < 0) problems.push('Children must be zero or more.');
  if (i.adults + i.children > rt.maxOccupancy) problems.push(`${rt.name} sleeps at most ${rt.maxOccupancy}.`);
  if (rt.maxAdults != null && i.adults > rt.maxAdults) problems.push(`${rt.name} takes at most ${rt.maxAdults} adults.`);
  if (rt.maxChildren === 0 && i.children > 0) problems.push(`${rt.name} is for adults only.`);
  else if (rt.maxChildren != null && i.children > rt.maxChildren) problems.push(`${rt.name} takes at most ${rt.maxChildren} ${rt.maxChildren === 1 ? 'child' : 'children'}.`);

  const relevant = i.seasons.filter((s) => s.startDate <= i.checkOut && s.endDate >= i.checkIn).sort(byPrecedence);

  // Restrictions. Minimum stay comes from the arrival night: that is the night
  // the owner is protecting (no one-night arrivals on Christmas Eve).
  const arrivalSeason = relevant.find((s) => covers(s, i.checkIn) && s.minStay != null);
  const minStay = arrivalSeason?.minStay ?? i.plan.minStay;
  if (n < minStay) {
    problems.push(`Arrivals on ${formatDate(i.checkIn)} need at least ${minStay} nights${arrivalSeason ? ` (${arrivalSeason.name})` : ''}.`);
  }
  if (i.plan.maxStay != null && n > i.plan.maxStay) problems.push(`${i.plan.name} allows at most ${i.plan.maxStay} nights.`);
  const cta = relevant.find((s) => s.closedToArrival && covers(s, i.checkIn));
  if (cta) problems.push(`No arrivals on ${formatDate(i.checkIn)} (${cta.name}).`);
  const ctd = relevant.find((s) => s.closedToDeparture && covers(s, i.checkOut));
  if (ctd) problems.push(`No departures on ${formatDate(i.checkOut)} (${ctd.name}).`);

  // Nightly prices: the most specific season that prices this plan, else the base.
  const base = i.prices.find((p) => p.seasonId === null) ?? null;
  const priced = new Map(i.prices.filter((p) => p.seasonId).map((p) => [p.seasonId!, p]));
  const nights: QuoteNight[] = [];
  const unpriced: string[] = [];
  const closed = new Set<string>();
  for (let k = 0; k < n; k++) {
    const date = addDays(i.checkIn, k);
    const here = relevant.filter((s) => covers(s, date));
    for (const s of here) if (s.stopSell) closed.add(s.name);
    const season = here.find((s) => priced.has(s.id));
    const row = season ? priced.get(season.id)! : base;
    if (!row) {
      unpriced.push(date);
      continue;
    }
    nights.push({ date, season: season?.name ?? null, cents: nightPrice(row, Math.max(i.adults, 0), Math.max(i.children, 0)) });
  }
  for (const name of closed) problems.push(`Not on sale for part of this stay (${name}).`);
  if (unpriced.length) {
    problems.push(
      `${i.plan.name} has no price for ${rt.name} on ${unpriced.length === 1 ? formatDate(unpriced[0]) : `${unpriced.length} of these nights`}.`,
    );
  }

  const accommodationCents = nights.reduce((sum, x) => sum + x.cents, 0);
  const vatCents = vatInside(accommodationCents);
  const levyCents = Math.round(((accommodationCents - vatCents) * Math.max(0, i.tourismLevyBps)) / 10_000);
  const totalCents = accommodationCents + levyCents;
  const noShowPercent = i.policy ? (i.policy.nonRefundable ? 100 : i.policy.noShowChargePercent) : 0;

  return result({
    available: problems.length === 0,
    nights,
    minStay,
    accommodationCents,
    vatCents,
    levyCents,
    totalCents,
    cancellation: cancellationSchedule(i.policy, i.checkIn, totalCents),
    noShowChargeCents: pct(totalCents, noShowPercent),
  });
}
