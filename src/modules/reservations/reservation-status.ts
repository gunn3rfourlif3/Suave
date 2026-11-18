/**
 * The reservation status machine, kept pure so the API, the week grid (Day 7)
 * and the booking site (Day 14) agree on what may happen next.
 *
 *   enquiry ─┬─> hold ─┬─> confirmed ─┬─> checked_in ──> checked_out
 *            │         │              ├─> no_show
 *            └─────────┴──────────────┴─> cancelled
 *
 * An enquiry is pencilled in and holds nothing. Hold, confirmed and checked_in
 * hold the room: the database's exclusion constraint covers exactly those.
 */

import { formatDate } from '../rates/quote.engine';

export const STATUSES = ['enquiry', 'hold', 'confirmed', 'checked_in', 'checked_out', 'cancelled', 'no_show'] as const;
export type ReservationStatus = (typeof STATUSES)[number];

/** Statuses that occupy the room. Must match the WHERE of ex_reservations_no_double_booking. */
export const ACTIVE_STATUSES: readonly ReservationStatus[] = ['hold', 'confirmed', 'checked_in'];
export const isActive = (s: ReservationStatus) => ACTIVE_STATUSES.includes(s);

/** Statuses a new reservation may start in. */
export const INITIAL_STATUSES = ['enquiry', 'hold', 'confirmed'] as const;
export type InitialStatus = (typeof INITIAL_STATUSES)[number];

export const TRANSITIONS: Record<ReservationStatus, readonly ReservationStatus[]> = {
  enquiry: ['hold', 'confirmed', 'cancelled'],
  hold: ['confirmed', 'cancelled'],
  confirmed: ['checked_in', 'cancelled', 'no_show'],
  checked_in: ['checked_out'],
  checked_out: [],
  cancelled: [],
  no_show: [],
};

export const STATUS_LABELS: Record<ReservationStatus, string> = {
  enquiry: 'Enquiry',
  hold: 'Provisional',
  confirmed: 'Confirmed',
  checked_in: 'In house',
  checked_out: 'Departed',
  cancelled: 'Cancelled',
  no_show: 'No-show',
};

export interface TransitionContext {
  checkIn: string;
  checkOut: string;
  /** 'YYYY-MM-DD' at the property. */
  today: string;
}

/**
 * Why a status change may not happen, as a sentence, or null when it may.
 * Overlap with other bookings is not checked here: that belongs to the
 * database, which sees every concurrent request.
 */
export function transitionProblem(from: ReservationStatus, to: ReservationStatus, c: TransitionContext): string | null {
  if (from === to) return `This reservation is already ${STATUS_LABELS[to].toLowerCase()}.`;
  if (!TRANSITIONS[from].includes(to)) {
    return `A reservation that is ${STATUS_LABELS[from].toLowerCase()} cannot become ${STATUS_LABELS[to].toLowerCase()}.`;
  }
  if (to === 'checked_in') {
    if (c.today < c.checkIn) return `Too early to check in: arrival is ${formatDate(c.checkIn)}.`;
    if (c.today >= c.checkOut) return `This stay ended on ${formatDate(c.checkOut)}; it cannot be checked in now.`;
  }
  if (to === 'no_show' && c.today < c.checkIn) return `A guest cannot be a no-show before ${formatDate(c.checkIn)}.`;
  return null;
}

/** Which statuses may change room, dates or party, and which parts. */
export function changeProblem(status: ReservationStatus, change: { checkIn?: boolean; other?: boolean }): string | null {
  if (status === 'checked_out' || status === 'cancelled' || status === 'no_show') {
    return `A reservation that is ${STATUS_LABELS[status].toLowerCase()} can no longer be changed.`;
  }
  // The guest is in the room: the arrival has happened and cannot move.
  if (status === 'checked_in' && change.checkIn) return 'The guest has checked in, so the arrival date cannot change.';
  return null;
}

const ALPHABET = 'ACDEFHJKMNPQRTUVWXY3479';

/**
 * A booking reference a person can read over the phone: the property's
 * initials and five characters with no 0/O, 1/I/L, 2/Z, 5/S, 6/G or 8/B to
 * confuse. "Kloof House" gives KH-7QX3M.
 */
export function makeReference(propertyName: string, rnd: () => number = Math.random): string {
  const words = propertyName.replace(/[^A-Za-z\s]/g, ' ').trim().split(/\s+/).filter(Boolean);
  const prefix = (words.length >= 2 ? words[0][0] + words[1][0] : (words[0] ?? 'SV').slice(0, 2)).toUpperCase().padEnd(2, 'X');
  let tail = '';
  for (let i = 0; i < 5; i++) tail += ALPHABET[Math.floor(rnd() * ALPHABET.length) % ALPHABET.length];
  return `${prefix}-${tail}`;
}
