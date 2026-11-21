import { req } from './api';
import { API_BASE } from './config';

export type Purpose = 'deposit' | 'balance' | 'guarantee' | 'damage_hold';
export type PaymentStatus = 'pending' | 'authorized' | 'paid' | 'captured' | 'voided' | 'failed' | 'expired' | 'cancelled';

export const PURPOSES: { value: Purpose; label: string; hint: string }[] = [
  { value: 'deposit', label: 'Deposit', hint: 'Taken now and kept against the stay.' },
  { value: 'balance', label: 'Balance', hint: 'What is still owed, taken now.' },
  { value: 'guarantee', label: 'Card guarantee', hint: 'Held on the card, not taken. Charge it for a no-show or late cancellation; otherwise release it.' },
  { value: 'damage_hold', label: 'Damage hold', hint: 'Held on the card, not taken. Release it after check-out, or charge it for damage.' },
];

export interface PaymentEvent { operation: string; outcome: string; amountCents: number | null; message: string | null; source: string; at: string; actor: string | null }

export interface Payment {
  id: string; reservationId: string; purpose: Purpose; purposeLabel: string; intent: 'sale' | 'authorization';
  status: PaymentStatus; statusLabel: string; provider: string; currency: string;
  amountCents: number; capturedCents: number; refundedCents: number; takenCents: number; refundableCents: number;
  providerRef: string | null; payUrl: string | null; linkExpiresAt: string; authorizedUntil: string | null;
  completedAt: string | null; failureMessage: string | null; review: boolean; note: string | null; createdAt: string;
  events?: PaymentEvent[];
}

export interface PaymentsView { provider: string; payable: boolean; suggest: Record<Purpose, number>; payments: Payment[] }
export type ActionResult = Payment & { outcome: 'succeeded' | 'pending' | 'failed'; message: string | null };

const json = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });

export const payments = {
  list: (reservationId: string) => req<PaymentsView>(`/reservations/${reservationId}/payments`),
  request: (reservationId: string, b: { purpose: Purpose; amountCents?: number; note?: string }) =>
    req<Payment>(`/reservations/${reservationId}/payments`, json(b)),
  cancel: (id: string) => req<Payment>(`/payments/${id}/cancel`, json({})),
  release: (id: string) => req<ActionResult>(`/payments/${id}/release`, json({})),
  capture: (id: string, b: { amountCents?: number; reason: string }) => req<ActionResult>(`/payments/${id}/capture`, json(b)),
  refund: (id: string, b: { amountCents: number; reason: string }) => req<ActionResult>(`/payments/${id}/refund`, json(b)),
};

/** Status colours: settled in the brand colour, holds in Hold, waiting in Clay, the rest muted. */
export const STATUS_TONE: Record<PaymentStatus, string> = {
  paid: 'bg-brand text-onbrand', captured: 'bg-brand text-onbrand', authorized: 'bg-hold text-ink',
  pending: 'border border-clay text-clay', failed: 'border border-danger text-danger',
  voided: 'border border-line text-muted', expired: 'border border-line text-muted', cancelled: 'border border-line text-muted',
};

// ---- the guest's page: no session, so plain fetch rather than req() ----

export interface GuestPayment {
  property: string; reference: string; guestName: string; stay: string; purpose: Purpose; purposeLabel: string;
  intent: 'sale' | 'authorization'; amountCents: number; currency: string; status: PaymentStatus;
  failureMessage: string | null; payable: boolean; linkExpiresAt: string;
  checkout: { widgetUrl: string | null; integrity: string | null; brands: string[]; dev: boolean } | null;
  unavailable: string | null;
}

async function guestCall(path: string, init?: RequestInit): Promise<GuestPayment> {
  const res = await fetch(`${API_BASE}/pay/${path}`, { ...init, headers: { 'Content-Type': 'application/json' } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((Array.isArray(body.message) ? body.message.join(', ') : body.message) || 'This payment link is not valid.');
  return body;
}

export const guestPay = {
  get: (token: string) => guestCall(encodeURIComponent(token)),
  result: (token: string, resourcePath?: string) => guestCall(`${encodeURIComponent(token)}/result`, { method: 'POST', body: JSON.stringify({ resourcePath }) }),
  dev: (token: string, approve: boolean) => guestCall(`${encodeURIComponent(token)}/dev`, { method: 'POST', body: JSON.stringify({ approve }) }),
};
