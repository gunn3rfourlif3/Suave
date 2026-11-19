/**
 * The folio engine: which ledger lines a folio posting makes, and how a stay's
 * price is spread over its nights. Pure, like the quote engine, so the rules
 * that keep every folio balanced are tested without a database.
 *
 * The model, in one paragraph. Money the guest has paid but not yet stayed
 * against is deferred revenue (a liability: it is still the guest's). A night
 * becomes income when it has been slept, through the nightly recognition job:
 * the night is charged to the guest ledger and credited to accommodation
 * income, VAT output and the tourism levy. After every posting the folio is
 * squared off between the two, so a folio never shows both money owed and
 * money held: the guest ledger carries what the guest owes, deferred revenue
 * what they have paid ahead, and their difference is always the folio
 * balance. Refundable damage deposits are not the guest's payment for
 * anything; they sit in guest deposits held and never touch the balance.
 *
 * Money is integer cents. Charges are VAT-inclusive (SA consumer pricing);
 * the levy is on top, on the amount excluding VAT, as the quote engine works
 * it out.
 */
import { addDays, nightsBetween, parseDate, VAT_BPS, vatInside } from '../rates/quote.engine';
import { AccountKey } from './chart';

export const POSTING_KINDS = [
  'room_night', 'room_charge', 'extra', 'payment', 'refund',
  'deposit_held', 'deposit_returned', 'deposit_forfeited', 'ota_commission', 'reversal',
] as const;
export type PostingKind = (typeof POSTING_KINDS)[number];
export type OriginalKind = Exclude<PostingKind, 'reversal'>;
export const PAYMENT_METHODS = ['cash', 'eft', 'card', 'ota', 'other'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const KIND_LABELS: Record<PostingKind, string> = {
  room_night: 'Night', room_charge: 'Accommodation', extra: 'Extra', payment: 'Payment', refund: 'Refund',
  deposit_held: 'Deposit held', deposit_returned: 'Deposit returned', deposit_forfeited: 'Deposit kept',
  ota_commission: 'OTA commission', reversal: 'Reversal',
};

export interface Line {
  account: AccountKey;
  debit: number;
  credit: number;
}

export interface PostingAmounts {
  kind: OriginalKind;
  /** The whole amount, VAT and levy included. Always positive (a night may be 0). */
  amountCents: number;
  vatCents: number;
  levyCents: number;
}

/** What the ledger holds for one folio. */
export interface FolioState {
  /** Guest ledger: what the guest owes. */
  receivable: number;
  /** Deferred revenue: what the guest has paid and not yet stayed against. */
  deferred: number;
  /** Refundable deposit held. */
  depositHeld: number;
}

export const EMPTY_STATE: FolioState = { receivable: 0, deferred: 0, depositHeld: 0 };
export const balanceOf = (s: FolioState) => s.receivable - s.deferred;

const dr = (account: AccountKey, cents: number): Line => ({ account, debit: cents, credit: 0 });
const cr = (account: AccountKey, cents: number): Line => ({ account, debit: 0, credit: cents });

/** The lines of a posting, before the folio is squared off. */
export function postingLines(p: PostingAmounts): Line[] {
  const a = p.amountCents;
  const net = (income: AccountKey, from: AccountKey): Line[] => [
    dr(from, a), cr(income, a - p.vatCents - p.levyCents), cr('vatOutput', p.vatCents), cr('levyPayable', p.levyCents),
  ];
  switch (p.kind) {
    case 'room_night':
    case 'room_charge':
      return net('accommodationIncome', 'guestLedger');
    case 'extra':
      return net('extrasIncome', 'guestLedger');
    case 'payment':
      return [dr('bank', a), cr('deferredRevenue', a)];
    case 'refund':
      return [dr('deferredRevenue', a), cr('bank', a)];
    case 'deposit_held':
      return [dr('bank', a), cr('depositsHeld', a)];
    case 'deposit_returned':
      return [dr('depositsHeld', a), cr('bank', a)];
    case 'deposit_forfeited':
      // Kept for damage: it becomes income, and VAT is due on it.
      return net('extrasIncome', 'depositsHeld');
    case 'ota_commission':
      // The channel keeps it from the payout, so it comes out of the bank.
      return [dr('otaCommission', a), cr('bank', a)];
  }
}

export const reverseLines = (lines: Line[]): Line[] => lines.map((l) => ({ account: l.account, debit: l.credit, credit: l.debit }));

/** How a posting moves the guest's balance (positive: they owe more). */
export function guestEffect(kind: OriginalKind, amountCents: number): number {
  switch (kind) {
    case 'room_night': case 'room_charge': case 'extra': case 'refund': return amountCents;
    case 'payment': return -amountCents;
    default: return 0;
  }
}

export function depositEffect(kind: OriginalKind, amountCents: number): number {
  if (kind === 'deposit_held') return amountCents;
  if (kind === 'deposit_returned' || kind === 'deposit_forfeited') return -amountCents;
  return 0;
}

export function applyLines(s: FolioState, lines: Line[]): FolioState {
  const out = { ...s };
  for (const l of lines) {
    if (l.account === 'guestLedger') out.receivable += l.debit - l.credit;
    if (l.account === 'deferredRevenue') out.deferred += l.credit - l.debit;
    if (l.account === 'depositsHeld') out.depositHeld += l.credit - l.debit;
  }
  return out;
}

/**
 * The transfer that leaves the guest ledger holding only what is owed and
 * deferred revenue only what is paid ahead. Prepayments are used up as nights
 * are charged; a payment at checkout clears what is owed.
 */
export function squareOff(s: FolioState): Line[] {
  const owed = Math.max(0, balanceOf(s));
  const t = s.receivable - owed;
  if (t > 0) return [dr('deferredRevenue', t), cr('guestLedger', t)];
  if (t < 0) return [dr('guestLedger', -t), cr('deferredRevenue', -t)];
  return [];
}

/** The whole ledger transaction for a posting: its lines, squared off, without empty lines. */
export function transaction(s: FolioState, lines: Line[]): { lines: Line[]; after: FolioState } {
  const moved = applyLines(s, lines);
  const all = [...lines, ...squareOff(moved)].filter((l) => l.debit !== 0 || l.credit !== 0);
  return { lines: all, after: applyLines(s, all) };
}

/** Why a posting cannot go on this folio. Empty when it can. */
export function postingProblems(s: FolioState, p: PostingAmounts, reversal = false): string[] {
  const out: string[] = [];
  const whole = (n: number) => Number.isInteger(n) && n >= 0;
  if (!whole(p.amountCents) || !whole(p.vatCents) || !whole(p.levyCents)) return ['Amounts are whole cents, zero or more.'];
  if (p.amountCents === 0 && p.kind !== 'room_night') out.push('The amount must be more than zero.');
  if (p.vatCents + p.levyCents > p.amountCents) out.push('VAT and levy cannot exceed the amount.');
  if (out.length) return out;
  const credit = Math.max(0, -balanceOf(s));
  const r = (n: number) => `R${(n / 100).toFixed(2)}`;
  if (!reversal) {
    if (p.kind === 'refund' && p.amountCents > credit) {
      out.push(credit ? `Only ${r(credit)} is in credit on this folio to refund.` : 'Nothing is in credit on this folio to refund.');
    }
    if ((p.kind === 'deposit_returned' || p.kind === 'deposit_forfeited') && p.amountCents > s.depositHeld) {
      out.push(s.depositHeld ? `Only ${r(s.depositHeld)} of deposit is held.` : 'No deposit is held on this folio.');
    }
  } else {
    // A reversed payment (a bounced EFT) may leave the guest owing: that is
    // the truth, not an error. Only a deposit must still be there to undo.
    if (p.kind === 'deposit_held' && p.amountCents > s.depositHeld) {
      out.push('That deposit has already been returned or kept; reverse that first.');
    }
  }
  return out;
}

// ---- spreading a stay over its nights ----

export interface NightCharge {
  date: string;
  amountCents: number;
  vatCents: number;
  levyCents: number;
}

export interface StayPricing {
  checkIn: string;
  checkOut: string;
  /** What the guest pays for the stay, VAT and levy included (reservations.total_cents). */
  totalCents: number;
  /** The quote the stay was sold on, if any. */
  quote: { nights: Array<{ date: string; cents: number }>; levyCents: number; totalCents: number } | null;
  /** The property's levy now: used only when there is no quote to say what was charged. */
  tourismLevyBps: number;
}

/** round(a * b / c), half up, exactly: a stay's cents times its cents overflows a double's integers. */
function mulDiv(a: number, b: number, c: number): number {
  if (c === 0) return 0;
  const n = BigInt(a) * BigInt(b);
  const d = BigInt(c);
  return Number((n * 2n + d) / (2n * d));
}

/** The levy inside a total that includes it, when only the rate is known. */
export function levyInside(totalCents: number, levyBps: number, vatBps = VAT_BPS): number {
  if (levyBps <= 0) return 0;
  // total = A + (A excl. VAT) x levy  =>  A = total x (1 + vat) / (1 + vat + levy)
  const accommodation = mulDiv(totalCents, 10_000 + vatBps, 10_000 + vatBps + levyBps);
  return totalCents - accommodation;
}

/**
 * The stay's total spread over its nights, so that the nights add up to the
 * total to the cent, and VAT and levy add up to the stay's VAT and levy.
 *
 * Each night's share follows the quote's night prices (a Saturday in season
 * costs more than a Tuesday out of it); a stay sold without a quote, or whose
 * quote no longer covers its nights, is spread evenly. A negotiated total is
 * spread in the same proportions. Rounding is cumulative, never per night, so
 * no cent is lost or invented across a long stay.
 */
export function nightCharges(i: StayPricing): NightCharge[] {
  if (parseDate(i.checkIn) === null || parseDate(i.checkOut) === null) return [];
  const n = nightsBetween(i.checkIn, i.checkOut);
  if (n < 1) return [];
  const dates = Array.from({ length: n }, (_, k) => addDays(i.checkIn, k));
  const byDate = new Map((i.quote?.nights ?? []).map((x) => [x.date, x.cents]));
  const quoted = i.quote && dates.every((d) => byDate.has(d)) && dates.some((d) => (byDate.get(d) ?? 0) > 0);
  const weights = dates.map((d) => (quoted ? Math.max(0, byDate.get(d)!) : 1));
  const W = weights.reduce((a, b) => a + b, 0);

  const T = Math.max(0, i.totalCents);
  const L = i.quote && i.quote.totalCents > 0 ? mulDiv(T, i.quote.levyCents, i.quote.totalCents) : levyInside(T, i.tourismLevyBps);
  const A = T - L;

  const out: NightCharge[] = [];
  let cumW = 0, prevA = 0, prevL = 0, prevV = 0;
  for (let k = 0; k < n; k++) {
    cumW += weights[k];
    const cumA = mulDiv(A, cumW, W);
    const cumL = mulDiv(L, cumW, W);
    const cumV = vatInside(cumA);
    out.push({ date: dates[k], amountCents: cumA - prevA + (cumL - prevL), vatCents: cumV - prevV, levyCents: cumL - prevL });
    prevA = cumA; prevL = cumL; prevV = cumV;
  }
  return out;
}

/** Nights whose income is due: slept (before today) and before departure. */
export const nightsDue = (charges: NightCharge[], today: string, checkOut: string) =>
  charges.filter((c) => c.date < today && c.date < checkOut);
