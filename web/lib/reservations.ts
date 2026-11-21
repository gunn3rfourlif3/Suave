'use client';
import { req } from './api';
import type { ReservationStatus } from './reservation-status';
import type { QuoteResult } from './rates';

export const SOURCES = [
  { value: 'direct', label: 'Direct' },
  { value: 'phone', label: 'Phone' },
  { value: 'email', label: 'Email' },
  { value: 'walk_in', label: 'Walk-in' },
  { value: 'website', label: 'Website' },
  { value: 'airbnb', label: 'Airbnb' },
  { value: 'booking_com', label: 'Booking.com' },
  { value: 'other', label: 'Other' },
] as const;
export type Source = (typeof SOURCES)[number]['value'];

export interface Reservation {
  id: string; propertyId: string; roomId: string; roomTypeId: string; ratePlanId: string | null; reference: string;
  status: ReservationStatus; checkIn: string; checkOut: string; adults: number; children: number; guestName: string;
  guestId: string | null; guestVip: boolean;
  guestEmail: string | null; guestPhone: string | null; notes: string | null; source: Source; totalCents: number;
  holdExpiresAt: string | null; cancellationReason: string | null; roomName: string; roomTypeName: string;
  ratePlanName: string | null; createdAt: string;
}

export interface ReservationEvent { kind: 'status' | 'change'; fromStatus: string | null; toStatus: string | null; note: string | null; at: string; actor: string | null }
export type ReservationDetail = Reservation & { quote: QuoteResult | null; events: ReservationEvent[] };

export interface NewReservation {
  roomId: string; ratePlanId?: string; checkIn: string; checkOut: string; adults: number; children: number;
  guestName: string; guestEmail?: string | null; guestPhone?: string | null; notes?: string | null; source: Source;
  status: 'enquiry' | 'hold' | 'confirmed'; holdHours?: number; override?: boolean;
  /** Card payments to ask the guest for as the booking is made. */
  payments?: Array<'deposit' | 'guarantee' | 'damage_hold'>;
}

export interface StayChange { roomId?: string; checkIn?: string; checkOut?: string; adults?: number; children?: number; keepPrice?: boolean; override?: boolean }

const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });
const qs = (o: Record<string, string>) => new URLSearchParams(o).toString();

export const reservations = {
  list: (propertyId: string, from: string, to: string, includeCancelled = false) =>
    req<Reservation[]>(`/reservations?${qs({ propertyId, from, to, includeCancelled: String(includeCancelled) })}`),
  get: (id: string) => req<ReservationDetail>(`/reservations/${id}`),
  create: (b: NewReservation) => req<ReservationDetail>('/reservations', json('POST', b)),
  update: (id: string, b: Partial<Pick<Reservation, 'guestName' | 'guestEmail' | 'guestPhone' | 'notes' | 'source'>>) =>
    req<ReservationDetail>(`/reservations/${id}`, json('PATCH', b)),
  change: (id: string, b: StayChange) => req<ReservationDetail>(`/reservations/${id}/change`, json('POST', b)),
  status: (id: string, to: ReservationStatus, extra: { reason?: string; holdHours?: number; releaseHolds?: boolean } = {}) =>
    req<ReservationDetail & { warnings?: string[] }>(`/reservations/${id}/status`, json('POST', { to, ...extra })),
};
