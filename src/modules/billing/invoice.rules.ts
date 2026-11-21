/**
 * What goes on a stay's invoice, credit note and receipts, worked out from
 * the folio's postings alone. Pure, so the rules that make an invoice agree
 * with the folio (and with SARS) are tested without a database.
 *
 * Postings are VAT-inclusive and accommodation carries the tourism levy on
 * top (see folio.engine.ts). On paper the levy is its own line with no VAT,
 * because it is collected for the levy body, not supplied by the property.
 * A reversed posting and the reversal that undoes it are left off together:
 * the pair nets to nothing, and an invoice shows what was supplied, not the
 * corrections on the way there.
 */
import { nightsBetween, addDays } from '../rates/quote.engine';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** "21 November 2026": documents spell the month out (en-ZA). */
export function longDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  return m ? `${+m[3]} ${MONTHS[+m[2] - 1]} ${m[1]}` : iso;
}
import type { OriginalKind, PostingKind } from '../ledger/folio.engine';

export interface DocPosting {
  id: string;
  kind: PostingKind;
  /** For a reversal, the kind of the posting it undoes. */
  originalKind: OriginalKind | null;
  description: string;
  nightDate: string | null;
  amountCents: number;
  vatCents: number;
  levyCents: number;
  method: string | null;
  externalRef: string | null;
  reversesId: string | null;
  reversed: boolean;
  postedAt: string;
}

export interface DocLine {
  kind: 'accommodation' | 'extra' | 'levy';
  description: string;
  detail?: string;
  quantity: number;
  /** Excluding VAT. */
  exclCents: number;
  vatCents: number;
  /** Including VAT: what the guest pays for the line. */
  inclCents: number;
}

export interface DocTotals {
  exclCents: number;
  vatCents: number;
  levyCents: number;
  totalCents: number;
}

export interface DocPayment {
  date: string;
  description: string;
  /** Positive for money in; a refund is negative. */
  amountCents: number;
}

export interface InvoiceContent {
  lines: DocLine[];
  totals: DocTotals;
  payments: DocPayment[];
  paidCents: number;
  /** What is still owed on paper: the total less payments. Zero on a settled folio. */
  balanceCents: number;
}

const CHARGES: OriginalKind[] = ['room_night', 'room_charge', 'extra', 'deposit_forfeited'];
const dateOf = (iso: string) => (iso ?? '').slice(0, 10);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Every posting still standing: not reversed, and not a reversal. */
export const standing = (postings: DocPosting[]) => postings.filter((p) => p.kind !== 'reversal' && !p.reversed);

/**
 * The invoice's lines and totals. Slept nights become one accommodation line
 * (quantity: nights) so a fortnight is not fourteen rows; anything charged by
 * hand keeps its own line and words. The levy, summed, is the last line.
 */
export function invoiceContent(postings: DocPosting[], o: { roomName: string }): InvoiceContent {
  const live = standing(postings);
  const lines: DocLine[] = [];
  const line = (kind: DocLine['kind'], description: string, p: { amountCents: number; vatCents: number; levyCents: number }, quantity = 1, detail?: string) => {
    const incl = p.amountCents - p.levyCents;
    lines.push({ kind, description, detail, quantity, exclCents: incl - p.vatCents, vatCents: p.vatCents, inclCents: incl });
  };

  const nights = live.filter((p) => p.kind === 'room_night').sort((a, b) => (a.nightDate! < b.nightDate! ? -1 : 1));
  if (nights.length) {
    const sum = nights.reduce((s, p) => ({ amountCents: s.amountCents + p.amountCents, vatCents: s.vatCents + p.vatCents, levyCents: s.levyCents + p.levyCents }),
      { amountCents: 0, vatCents: 0, levyCents: 0 });
    line('accommodation', `Accommodation · ${o.roomName}`, sum, nights.length, nightsDetail(nights.map((p) => p.nightDate!)));
  }
  for (const p of live) {
    if (p.kind === 'room_charge') line('accommodation', p.description, p);
    if (p.kind === 'extra') line('extra', p.description, p);
    // Kept for damage: a supply like any extra, with VAT (and paid from the deposit, below).
    if (p.kind === 'deposit_forfeited') line('extra', p.description, p);
  }
  const levy = live.filter((p) => CHARGES.includes(p.kind as OriginalKind)).reduce((s, p) => s + p.levyCents, 0);
  if (levy > 0) lines.push({ kind: 'levy', description: 'Tourism levy', detail: 'Collected on accommodation; no VAT', quantity: 1, exclCents: levy, vatCents: 0, inclCents: levy });

  const totals: DocTotals = {
    exclCents: lines.filter((l) => l.kind !== 'levy').reduce((s, l) => s + l.exclCents, 0),
    vatCents: lines.reduce((s, l) => s + l.vatCents, 0),
    levyCents: levy,
    totalCents: lines.reduce((s, l) => s + l.inclCents, 0),
  };

  const payments: DocPayment[] = [];
  for (const p of live) {
    if (p.kind === 'payment') payments.push({ date: dateOf(p.postedAt), description: p.description, amountCents: p.amountCents });
    if (p.kind === 'refund') payments.push({ date: dateOf(p.postedAt), description: p.description, amountCents: -p.amountCents });
    if (p.kind === 'deposit_forfeited') payments.push({ date: dateOf(p.postedAt), description: 'Paid from the damage deposit', amountCents: p.amountCents });
  }
  const paidCents = payments.reduce((s, p) => s + p.amountCents, 0);
  return { lines, totals, payments, paidCents, balanceCents: totals.totalCents - paidCents };
}

/** "3 nights, 12 to 15 November 2026" (the date the guest leaves), or the nights listed when they are not one run. */
export function nightsDetail(dates: string[]): string {
  if (!dates.length) return '';
  const sorted = [...dates].sort();
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const contiguous = nightsBetween(first, last) === sorted.length - 1;
  if (!contiguous) return `${plural(sorted.length, 'night')}: ${sorted.map(longDate).join(', ')}`;
  return `${plural(sorted.length, 'night')}, ${longDate(first)} to ${longDate(addDays(last, 1))}`;
}

// ---- settling ----

export const SETTLEABLE_STATUSES = ['checked_out', 'cancelled', 'no_show'] as const;

/**
 * Why a folio cannot be settled yet, in sentences; empty when it can. A
 * settled folio has nothing owed, nothing in credit and no deposit held:
 * otherwise it is not finished, it is forgotten.
 */
export function settleProblems(s: { status: string; balanceCents: number; depositHeldCents: number }): string[] {
  const out: string[] = [];
  if (!(SETTLEABLE_STATUSES as readonly string[]).includes(s.status)) out.push('Check the guest out before settling the folio.');
  if (s.balanceCents > 0) out.push(`The guest still owes ${zar(s.balanceCents)}.`);
  if (s.balanceCents < 0) out.push(`${zar(-s.balanceCents)} is in credit: refund it before settling.`);
  if (s.depositHeldCents > 0) out.push(`A damage deposit of ${zar(s.depositHeldCents)} is still held: return or keep it first.`);
  return out;
}

/** Two invoices say the same thing: no credit note and reissue needed. */
export const sameContent = (a: Pick<InvoiceContent, 'lines' | 'totals'>, b: Pick<InvoiceContent, 'lines' | 'totals'>) =>
  JSON.stringify({ l: a.lines, t: a.totals }) === JSON.stringify({ l: b.lines, t: b.totals });

// ---- numbering and the supplier's details ----

export type DocumentKind = 'invoice' | 'credit_note';

/**
 * "KH-INV-00042". Numbers run per property and per kind without gaps (the
 * counter row is taken in the same transaction as the document, so a failed
 * checkout rolls its number back too).
 */
export function documentNumber(prefix: string, kind: DocumentKind, seq: number): string {
  return `${prefix}-${kind === 'invoice' ? 'INV' : 'CN'}-${String(seq).padStart(5, '0')}`;
}

export const INVOICE_PREFIX = /^[A-Z0-9]{1,8}$/;

/** A property's default prefix: its initials, as booking references use. */
export function defaultPrefix(propertyName: string): string {
  const words = propertyName.replace(/[^A-Za-z0-9\s]/g, ' ').trim().split(/\s+/).filter(Boolean);
  const p = words.length >= 2 ? words[0][0] + words[1][0] : (words[0] ?? 'SV').slice(0, 2);
  return p.toUpperCase();
}

/** A South African VAT number: ten digits, starting with 4. */
export const isVatNumber = (s: string) => /^4\d{9}$/.test(s.replace(/\s+/g, ''));

/**
 * Only a VAT vendor may issue a tax invoice. Without a VAT number on the
 * property the document is an invoice, and says so, rather than claiming a
 * status the business does not have.
 */
export const documentTitle = (kind: DocumentKind, vatNumber: string | null) =>
  kind === 'credit_note' ? (vatNumber ? 'Tax credit note' : 'Credit note') : vatNumber ? 'Tax invoice' : 'Invoice';

/**
 * Above R5 000 a full tax invoice also names the recipient's address (and
 * VAT number, if they have one); at or below it an abridged one is enough.
 */
export const FULL_TAX_INVOICE_ABOVE_CENTS = 500_000;
export const needsRecipientAddress = (totalCents: number) => totalCents > FULL_TAX_INVOICE_ABOVE_CENTS;

// ---- receipts ----

export const RECEIPT_KINDS: PostingKind[] = ['payment', 'refund', 'deposit_held', 'deposit_returned'];

export const RECEIPT_TITLES: Partial<Record<PostingKind, string>> = {
  payment: 'Receipt', refund: 'Refund', deposit_held: 'Deposit receipt', deposit_returned: 'Deposit returned',
};

/** A receipt's number: the booking reference and the money movement's place on the folio, so it is stable. */
export const receiptNumber = (reference: string, ordinal: number) => `${reference}-R${ordinal}`;

// ---- money and words ----

/** "R 1 234,56": en-ZA, built by hand so the server prints the same on every platform. */
export function zar(cents: number): string {
  const neg = cents < 0;
  const abs = Math.abs(Math.round(cents));
  const whole = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${neg ? '−' : ''}R ${whole},${String(abs % 100).padStart(2, '0')}`;
}

export function addressLines(a: Record<string, string | undefined> | null | undefined): string[] {
  if (!a) return [];
  const town = [a.city, a.postalCode].filter((x) => x && x.trim()).join(' ');
  return [a.line1, a.line2, a.suburb, town, a.province, a.country].map((x) => (x ?? '').trim()).filter(Boolean);
}
