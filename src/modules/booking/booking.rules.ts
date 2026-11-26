import { CancellationStep, nightsBetween, parseDate, Quote } from '../rates/quote.engine';
import { shareOf } from '../payments/payment.rules';

/**
 * The direct booking site's decisions, pure so they can be tested without a
 * database: which site a host opens, whether a search may be asked at all,
 * what the guest is shown, and what they are asked to pay.
 */

/** How the guest secures a booking made online. */
export const SITE_PAYMENTS = ['deposit', 'full', 'guarantee'] as const;
export type SitePayment = (typeof SITE_PAYMENTS)[number];
export const SITE_PAYMENT_LABELS: Record<SitePayment, string> = {
  deposit: 'Deposit (the property’s deposit share)',
  full: 'Paid in full at booking',
  guarantee: 'Card guarantee (held, not taken)',
};

/** The longest stay the site sells; longer stays are a conversation with the desk. */
export const MAX_SITE_NIGHTS = 30;
export const MAX_PARTY = 12;

export const SLUG = /^[a-z0-9]([a-z0-9-]{0,58}[a-z0-9])?$/;
const HEX = /^#[0-9a-f]{6}$/;

/** "Kloof House – Franschhoek" -> "kloof-house-franschhoek". */
export function slugFrom(raw: string): string {
  return (raw ?? '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
}

export function slugProblem(slug: string): string | null {
  return SLUG.test(slug) ? null : 'The web address name may use lowercase letters, digits and hyphens, up to 60 characters.';
}

/** `#1F2A24` or `1f2a24` -> `#1f2a24`; anything else is refused. */
export function normaliseColour(raw: string | null | undefined): { ok: true; colour: string | null } | { ok: false; error: string } {
  const t = (raw ?? '').trim().toLowerCase();
  if (!t) return { ok: true, colour: null };
  const c = t.startsWith('#') ? t : `#${t}`;
  return HEX.test(c) ? { ok: true, colour: c } : { ok: false, error: 'A brand colour is six hex digits, like #1F2A24.' };
}

// ---- which site a host opens ----

export interface SiteRow {
  vendorId: string;
  propertyId: string;
  slug: string;
  name: string;
  matchedBy: 'domain' | 'vendor';
}

export type SitePick =
  | { kind: 'site'; site: SiteRow }
  | { kind: 'choose'; choices: { slug: string; name: string }[] }
  | { kind: 'none' };

/**
 * A property's own domain opens that property whatever the path says. A
 * vendor's host opens the property named, or the only one it has online;
 * with several and none named, the guest chooses.
 */
export function pickSite(rows: SiteRow[], propertySlug?: string | null): SitePick {
  if (!rows.length) return { kind: 'none' };
  const domain = rows.find((r) => r.matchedBy === 'domain');
  if (domain) return { kind: 'site', site: domain };
  const wanted = (propertySlug ?? '').trim().toLowerCase();
  if (wanted) {
    const hit = rows.find((r) => r.slug === wanted);
    return hit ? { kind: 'site', site: hit } : { kind: 'none' };
  }
  if (rows.length === 1) return { kind: 'site', site: rows[0] };
  return { kind: 'choose', choices: rows.map((r) => ({ slug: r.slug, name: r.name })) };
}

// ---- may this search be asked ----

export interface SearchInput {
  checkIn: string;
  checkOut: string;
  adults: number;
  children: number;
  /** The property's own today (rates.service todayIn). */
  today: string;
  minLeadDays: number;
  maxAdvanceDays: number;
}

/** Sentences a guest can act on. Empty means search. */
export function searchProblems(i: SearchInput): string[] {
  if (parseDate(i.checkIn) === null || parseDate(i.checkOut) === null) return ['Choose real arrival and departure dates.'];
  const out: string[] = [];
  const nights = nightsBetween(i.checkIn, i.checkOut);
  if (nights < 1) out.push('Departure must be after arrival.');
  else if (nights > MAX_SITE_NIGHTS) out.push(`Stays of more than ${MAX_SITE_NIGHTS} nights are booked with us directly. Please get in touch.`);
  const lead = nightsBetween(i.today, i.checkIn);
  if (lead < 0) out.push('Arrival is in the past.');
  else if (lead < i.minLeadDays) {
    out.push(i.minLeadDays === 1
      ? 'Online bookings open from tomorrow. For tonight, please call us.'
      : `Online bookings need ${i.minLeadDays} days’ notice. For sooner, please call us.`);
  }
  if (lead > i.maxAdvanceDays) out.push('We are not taking bookings that far ahead yet.');
  if (!Number.isInteger(i.adults) || i.adults < 1) out.push('At least one adult stays.');
  if (!Number.isInteger(i.children) || i.children < 0) out.push('Children cannot be a negative number.');
  if (i.adults + i.children > MAX_PARTY) out.push(`For more than ${MAX_PARTY} guests, please get in touch.`);
  return out;
}

// ---- what the guest is shown ----

export interface PublicRate {
  ratePlanId: string;
  ratePlan: string;
  mealPlan: string | null;
  totalCents: number;
  accommodationCents: number;
  vatCents: number;
  levyCents: number;
  nights: number;
  /** Rounded down to the rand, for "from R2 450 a night". */
  perNightCents: number;
  cancellation: CancellationStep[];
  noShowChargeCents: number;
  policy: string | null;
}

export interface PublicRoomType {
  id: string;
  name: string;
  description: string | null;
  maxOccupancy: number;
  beds: { type: string; count: number }[];
  amenities: string[];
  sizeSqm: number | null;
}

export interface Offer extends PublicRoomType {
  /** Rooms of this type still free for these nights, capped so the site never reads like an inventory report. */
  roomsLeft: number;
  rates: PublicRate[];
  /** Why nothing can be sold, when rates is empty. */
  reason: string | null;
}

export const ROOMS_LEFT_SHOWN = 3;

/**
 * One offer per room type: its rates that can be sold for this stay, cheapest
 * first, or the one reason it cannot. Problems from the quote engine are
 * already sentences; the first that every plan shares is the one shown, so a
 * guest reads "Minimum stay is 2 nights" rather than a list.
 */
export function offerFor(
  type: PublicRoomType,
  freeRooms: number,
  quotes: Quote[],
  plans: Map<string, { mealPlan: string | null; policy: string | null }>,
): Offer {
  const sellable = quotes.filter((q) => q.available && q.nights.length > 0 && q.totalCents > 0);
  const rates = freeRooms > 0
    ? sellable.map((q) => toPublicRate(q, plans.get(q.ratePlanId))).sort((a, b) => a.totalCents - b.totalCents)
    : [];
  let reason: string | null = null;
  if (!rates.length) {
    if (freeRooms < 1) reason = 'Fully booked for these nights.';
    else if (!quotes.length) reason = 'Not available online. Please get in touch.';
    else {
      const first = quotes.map((q) => q.problems.find(Boolean)).find(Boolean);
      reason = first ?? 'Not available for these nights.';
    }
  }
  return { ...type, roomsLeft: Math.min(freeRooms, ROOMS_LEFT_SHOWN), rates, reason };
}

export function toPublicRate(q: Quote, plan?: { mealPlan: string | null; policy: string | null }): PublicRate {
  const nights = q.nights.length;
  return {
    ratePlanId: q.ratePlanId,
    ratePlan: q.ratePlan,
    mealPlan: plan?.mealPlan ?? null,
    totalCents: q.totalCents,
    accommodationCents: q.accommodationCents,
    vatCents: q.vatCents,
    levyCents: q.levyCents,
    nights,
    perNightCents: nights ? Math.floor(q.accommodationCents / nights / 100) * 100 : 0,
    cancellation: q.cancellation,
    noShowChargeCents: q.noShowChargeCents,
    policy: plan?.policy ?? null,
  };
}

/** Available first, then by the lowest price; sold-out types keep the house's own order. */
export function sortOffers(offers: Offer[]): Offer[] {
  return offers
    .map((o, i) => ({ o, i }))
    .sort((a, b) => {
      const pa = a.o.rates[0]?.totalCents ?? Infinity;
      const pb = b.o.rates[0]?.totalCents ?? Infinity;
      if (pa === pb) return a.i - b.i;
      return pa - pb;
    })
    .map(({ o }) => o);
}

// ---- what the guest pays ----

export interface PaymentAsk {
  purpose: 'deposit' | 'guarantee';
  amountCents: number;
}

/**
 * The money that turns a hold into a confirmed booking. A deposit with no
 * deposit share set would ask for nothing and confirm nothing, so it falls
 * back to a card guarantee for the stay.
 */
export function paymentAsk(payment: SitePayment, depositBps: number, totalCents: number): PaymentAsk {
  if (payment === 'full') return { purpose: 'deposit', amountCents: totalCents };
  if (payment === 'deposit') {
    const share = shareOf(totalCents, depositBps);
    if (share > 0) return { purpose: 'deposit', amountCents: share };
  }
  return { purpose: 'guarantee', amountCents: totalCents };
}

/** Said to the owner when they save settings that will not do what they read like. */
export function settingsWarnings(i: { enabled: boolean; payment: SitePayment; depositBps: number; activePlans: number; pricedTypes: number }): string[] {
  const out: string[] = [];
  if (i.payment === 'deposit' && i.depositBps <= 0) {
    out.push('This property has no deposit share set, so online bookings will be secured with a card guarantee instead. Set a deposit share on the property to take a deposit.');
  }
  if (i.enabled && i.activePlans === 0) out.push('No rate plan is on sale, so the site will show nothing to book.');
  else if (i.enabled && i.pricedTypes === 0) out.push('No room type has a price yet, so the site will show nothing to book.');
  return out;
}
