/**
 * The reservation status vocabulary for the web app. A copy of the API's
 * src/modules/reservations/reservation-status.ts (web/ cannot import from
 * src/); test/web-reservation-status.spec.ts fails if they drift, so the
 * calendar never offers a button the API will refuse.
 */
export const STATUSES = ['enquiry', 'hold', 'confirmed', 'checked_in', 'checked_out', 'cancelled', 'no_show'] as const;
export type ReservationStatus = (typeof STATUSES)[number];

export const ACTIVE_STATUSES: readonly ReservationStatus[] = ['hold', 'confirmed', 'checked_in'];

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

/** What the button that moves a booking into each status says. */
export const ACTION_LABELS: Record<ReservationStatus, string> = {
  enquiry: 'Make enquiry',
  hold: 'Hold provisionally',
  confirmed: 'Confirm',
  checked_in: 'Check in',
  checked_out: 'Check out',
  cancelled: 'Cancel booking',
  no_show: 'Mark no-show',
};

/** A booking can still be moved or edited. Mirrors changeProblem() in the API. */
export const isChangeable = (s: ReservationStatus) => !['checked_out', 'cancelled', 'no_show'].includes(s);

/**
 * Bar colours. Confirmed is the brand colour (the brand book's "confirmed
 * bookings"), so a property's own branding repaints it; in house is Clay,
 * provisional is Hold, an enquiry is only an outline because it holds nothing.
 */
export const STATUS_BAR: Record<ReservationStatus, string> = {
  confirmed: 'bg-brand text-onbrand',
  checked_in: 'bg-clay text-bone',
  hold: 'bg-tint text-ink',
  enquiry: 'border border-dashed border-ink-muted bg-card text-muted',
  checked_out: 'bg-linen text-muted',
  cancelled: 'border border-line bg-card text-muted line-through',
  no_show: 'border border-line bg-card text-muted line-through',
};
