import { req } from './api';

export type PostingKind =
  | 'room_night' | 'room_charge' | 'extra' | 'payment' | 'refund'
  | 'deposit_held' | 'deposit_returned' | 'deposit_forfeited' | 'ota_commission' | 'reversal';
export const PAYMENT_METHODS = [
  { value: 'card', label: 'Card' }, { value: 'eft', label: 'EFT' }, { value: 'cash', label: 'Cash' },
  { value: 'ota', label: 'Paid via channel' }, { value: 'other', label: 'Other' },
] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number]['value'];

export interface Posting {
  id: string; kind: PostingKind; label: string; description: string; nightDate: string | null;
  amountCents: number; vatCents: number; levyCents: number; method: string | null; externalRef: string | null;
  reversesId: string | null; reversed: boolean; guestEffectCents: number; postedAt: string; actor: string | null;
}

export interface FolioView {
  folio: { id: string; status: 'open' | 'settled'; currency: string; settledAt: string | null } | null;
  reservation: { id: string; reference: string; status: string; totalCents: number };
  postings: Posting[];
  totals: { chargesCents: number; paymentsCents: number; refundsCents: number; balanceCents: number; depositHeldCents: number; commissionCents: number };
  nights: Array<{ date: string; amountCents: number; vatCents: number; levyCents: number; posted: boolean; due: boolean }>;
  toComeCents: number;
  reconciled: boolean;
}

const json = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });
const base = (id: string) => `/reservations/${id}/folio`;

export const folios = {
  get: (id: string) => req<FolioView>(base(id)),
  charge: (id: string, b: { kind: 'extra' | 'room_charge'; description: string; amountCents: number; quantity?: number }) =>
    req<FolioView>(`${base(id)}/charges`, json(b)),
  pay: (id: string, b: { amountCents: number; method: PaymentMethod; reference?: string }) => req<FolioView>(`${base(id)}/payments`, json(b)),
  refund: (id: string, b: { amountCents: number; method: PaymentMethod; reason: string }) => req<FolioView>(`${base(id)}/refunds`, json(b)),
  deposit: (id: string, b: { action: 'hold' | 'return' | 'forfeit'; amountCents: number; method?: PaymentMethod; note?: string }) =>
    req<FolioView>(`${base(id)}/deposits`, json(b)),
  nights: (id: string) => req<FolioView & { posted: number }>(`${base(id)}/nights`, json({})),
  reverse: (postingId: string, reason: string) => req<FolioView>(`/folio-postings/${postingId}/reverse`, json({ reason })),
};

/** "Owes R 1 200", "In credit R 300", "Settled": the guest's side of the folio in words. */
export function balanceWords(cents: number): string {
  return cents > 0 ? 'Owes' : cents < 0 ? 'In credit' : 'Settled';
}
