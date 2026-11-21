/**
 * Card payments on a stay, as pure rules: what each kind of request does,
 * which states follow which, what the folio sees, and how much may still be
 * captured or refunded. The service applies these under the payment's row
 * lock; test/payment-rules.spec.ts pins them.
 *
 * Two kinds of money, deliberately kept apart:
 *  - a deposit or the balance is a sale: the money is taken, and it reaches
 *    the folio as a payment (deferred revenue until the nights are slept);
 *  - a guarantee or a damage hold is a pre-authorisation: the money is only
 *    reserved on the card. Nothing reaches the folio or the ledger until it is
 *    captured, because nothing has moved; an uncaptured hold is voided, and
 *    the books never knew about it.
 * A captured guarantee becomes a payment (a no-show or late-cancellation
 * fee). A captured damage hold becomes a damage deposit held, which the folio
 * then returns or keeps as it does any deposit.
 */
import type { PostingKind } from '../ledger/folio.engine';

export const PURPOSES = ['deposit', 'balance', 'guarantee', 'damage_hold'] as const;
export type Purpose = (typeof PURPOSES)[number];
export type Intent = 'sale' | 'authorization';

export const STATUSES = ['pending', 'authorized', 'paid', 'captured', 'voided', 'failed', 'expired', 'cancelled'] as const;
export type PaymentStatus = (typeof STATUSES)[number];

export const PURPOSE_LABELS: Record<Purpose, string> = {
  deposit: 'Deposit', balance: 'Balance', guarantee: 'Card guarantee', damage_hold: 'Damage hold',
};
export const STATUS_LABELS: Record<PaymentStatus, string> = {
  pending: 'Waiting for the guest', authorized: 'Held on card', paid: 'Paid', captured: 'Captured',
  voided: 'Released', failed: 'Declined', expired: 'Link expired', cancelled: 'Cancelled',
};

export const intentOf = (p: Purpose): Intent => (p === 'guarantee' || p === 'damage_hold' ? 'authorization' : 'sale');

/** How long a guest has to use a payment link. */
export const LINK_HOURS = 72;
/**
 * Card schemes let most merchants keep a pre-authorisation for about seven
 * days before the issuer may release it. Lodging can claim longer, but only
 * with the right merchant category and acquirer setup; seven is the safe
 * promise until Peach confirms the property's.
 */
export const AUTH_VALID_DAYS = 7;

const NEXT: Record<PaymentStatus, PaymentStatus[]> = {
  pending: ['authorized', 'paid', 'failed', 'expired', 'cancelled'],
  // A declined card may be tried again (or another card) while the link lives.
  failed: ['pending', 'authorized', 'paid', 'expired', 'cancelled'],
  authorized: ['captured', 'voided'],
  paid: [],
  captured: [],
  voided: [],
  expired: [],
  cancelled: [],
};

export function transitionProblem(from: PaymentStatus, to: PaymentStatus): string | null {
  if (from === to) return null;
  return NEXT[from].includes(to) ? null : `A payment that is ${STATUS_LABELS[from].toLowerCase()} cannot become ${STATUS_LABELS[to].toLowerCase()}.`;
}

/** Waiting on the guest: the link still works. */
export const isOpen = (s: PaymentStatus) => s === 'pending' || s === 'failed';
/** Money moved and may come back. */
export const isSettled = (s: PaymentStatus) => s === 'paid' || s === 'captured';

/** The folio posting money taken or returned through the card makes. */
export function folioKind(purpose: Purpose, movement: 'in' | 'out'): Extract<PostingKind, 'payment' | 'refund' | 'deposit_held' | 'deposit_returned'> {
  if (purpose === 'damage_hold') return movement === 'in' ? 'deposit_held' : 'deposit_returned';
  return movement === 'in' ? 'payment' : 'refund';
}

export interface PaymentFigures {
  status: PaymentStatus;
  amountCents: number;
  capturedCents: number;
  refundedCents: number;
}

/** What was actually taken: the whole of a sale, or what was captured of a hold. */
export const takenCents = (p: PaymentFigures) => (p.status === 'paid' ? p.amountCents : p.status === 'captured' ? p.capturedCents : 0);
export const refundableCents = (p: PaymentFigures) => Math.max(0, takenCents(p) - p.refundedCents);

const r = (c: number) => `R${(c / 100).toFixed(2)}`;

/** A hold is captured once, for at most what was held (the rest is released by the capture). */
export function captureProblem(p: PaymentFigures, cents: number): string | null {
  if (p.status !== 'authorized') return 'Only a card hold can be captured.';
  if (!Number.isInteger(cents) || cents < 1) return 'Capture at least one cent.';
  if (cents > p.amountCents) return `Only ${r(p.amountCents)} is held on the card.`;
  return null;
}

export function voidProblem(p: PaymentFigures): string | null {
  return p.status === 'authorized' ? null : 'Only a card hold that has not been captured can be released.';
}

/**
 * A refund cannot exceed what this card paid less what it has already had
 * back, and (for a sale) cannot exceed what the folio has in credit: money
 * the guest has already stayed against is earned, and giving it back is a
 * correction to the charges first. A damage deposit must still be held.
 */
export function refundProblem(p: PaymentFigures, cents: number, folio: { creditCents: number; depositHeldCents: number }, purpose: Purpose): string | null {
  if (!isSettled(p.status)) return 'Only money that was taken can be refunded.';
  if (!Number.isInteger(cents) || cents < 1) return 'Refund at least one cent.';
  const left = refundableCents(p);
  if (cents > left) return left ? `Only ${r(left)} of this payment is left to refund.` : 'This payment has been refunded in full.';
  if (purpose === 'damage_hold') {
    if (cents > folio.depositHeldCents) return folio.depositHeldCents ? `Only ${r(folio.depositHeldCents)} of deposit is still held.` : 'No deposit is held on this folio.';
  } else if (cents > folio.creditCents) {
    return folio.creditCents
      ? `Only ${r(folio.creditCents)} is in credit on this folio. Reverse or reduce a charge before refunding more.`
      : 'Nothing is in credit on this folio to refund. Reverse or reduce a charge first.';
  }
  return null;
}

/**
 * A share of the stay in basis points, rounded to the cent. Integers only:
 * the product stays far below 2^53 for any stay the DTOs allow.
 */
export function shareOf(totalCents: number, bps: number): number {
  if (bps <= 0 || totalCents <= 0) return 0;
  return Math.round((totalCents * Math.min(bps, 10_000)) / 10_000);
}

export interface SuggestInput {
  totalCents: number;
  depositBps: number;
  damageHoldCents: number;
  /** What the folio says is owed now, or would be once the stay is charged. */
  outstandingCents: number;
}

/** The amount a request starts from when the desk does not type one. */
export function suggestedCents(purpose: Purpose, i: SuggestInput): number {
  switch (purpose) {
    case 'deposit': return shareOf(i.totalCents, i.depositBps);
    case 'balance': return Math.max(0, i.outstandingCents);
    case 'guarantee': return i.totalCents;
    case 'damage_hold': return Math.max(0, i.damageHoldCents);
  }
}

/** A link lasts LINK_HOURS, and never past the moment a provisional booking lapses. */
export function linkExpiry(now: Date, holdExpiresAt: Date | null): Date {
  const cap = new Date(now.getTime() + LINK_HOURS * 3_600_000);
  return holdExpiresAt && holdExpiresAt < cap ? holdExpiresAt : cap;
}

/** Bookings that may be asked for money: anything that holds the room or has happened. */
export const PAYABLE_STATUSES = ['hold', 'confirmed', 'checked_in', 'checked_out'];
