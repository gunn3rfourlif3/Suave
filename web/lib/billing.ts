import { req } from './api';
import type { FolioView, PaymentMethod } from './folio';

export interface CheckoutPreview {
  reservation: { id: string; reference: string; status: string; guestName: string; roomName: string; checkIn: string; checkOut: string; totalCents: number };
  today: string;
  canCheckOut: boolean;
  nightsToCharge: number;
  nightsToChargeCents: number;
  earlyNights: number;
  chargesCents: number;
  balanceCents: number;
  depositHeldCents: number;
  cardHolds: Array<{ id: string; purpose: string; label: string; amountCents: number }>;
  openLinks: Array<{ id: string; label: string; amountCents: number }>;
  guestEmail: string | null;
  vatRegistered: boolean;
  fullTaxInvoice: boolean;
  folioStatus: string;
}

export interface InvoiceSummary {
  id: string; kind: 'invoice' | 'credit_note'; title: string; number: string; issuedOn: string; totalCents: number;
  vatCents: number; levyCents: number; recipient: string; creditsNumber: string | null; cancelled: boolean; createdAt: string;
  deliveries?: Array<{ recipient: string; accepted: boolean; error: string | null; at: string }>;
}

export interface Delivery { to: string; accepted: boolean; error: string | null }

export interface SettleResult {
  settled: boolean;
  problems: string[];
  invoice: InvoiceSummary | null;
  creditNote: InvoiceSummary | null;
  emailed: Delivery | null;
  warnings: string[];
  folio: FolioView;
}

export interface InvoiceTo { name: string; address?: string; vatNumber?: string }

export interface CheckoutInput {
  payment?: { amountCents: number; method: PaymentMethod; reference?: string };
  deposit?: { action: 'return' | 'forfeit'; amountCents: number; method?: PaymentMethod; note?: string };
  invoiceTo?: InvoiceTo;
  email?: boolean;
  emailTo?: string;
  releaseCardHolds?: boolean;
  leaveBalanceOpen?: boolean;
}

const json = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });

export const billing = {
  preview: (id: string) => req<CheckoutPreview>(`/reservations/${id}/checkout`),
  checkout: (id: string, b: CheckoutInput) => req<SettleResult>(`/reservations/${id}/checkout`, json(b)),
  settle: (id: string, b: { invoiceTo?: InvoiceTo; email?: boolean; emailTo?: string } = {}) =>
    req<SettleResult>(`/reservations/${id}/folio/settle`, json(b)),
  reopen: (id: string, reason: string) => req<FolioView>(`/reservations/${id}/folio/reopen`, json({ reason })),
  invoices: (id: string) => req<InvoiceSummary[]>(`/reservations/${id}/invoices`),
  invoice: (id: string) => req<{ invoice: InvoiceSummary; html: string }>(`/invoices/${id}`),
  emailInvoice: (id: string, to?: string) => req<Delivery>(`/invoices/${id}/email`, json(to ? { to } : {})),
  receipt: (postingId: string) => req<{ receipt: { number: string; title: string }; html: string }>(`/folio-postings/${postingId}/receipt`),
  emailReceipt: (postingId: string, to?: string) => req<Delivery>(`/folio-postings/${postingId}/receipt/email`, json(to ? { to } : {})),
};

/** Postings that have a receipt: money in or out, and deposits. Must match RECEIPT_KINDS in the API. */
export const RECEIPT_KINDS = ['payment', 'refund', 'deposit_held', 'deposit_returned'] as const;

/** "Sent to a@b.test" or why not, for the desk. */
export const deliveryWords = (d: Delivery) => (d.accepted ? `Sent to ${d.to}.` : `Not sent to ${d.to}: ${d.error ?? 'refused'}.`);
