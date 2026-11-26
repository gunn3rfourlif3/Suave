'use client';
import { req } from './api';
import { API_BASE } from './config';

export type SitePayment = 'deposit' | 'full' | 'guarantee';
export const SITE_PAYMENT_LABELS: Record<SitePayment, string> = {
  deposit: 'Deposit (the property’s deposit share)',
  full: 'Paid in full at booking',
  guarantee: 'Card guarantee (held, not taken)',
};

export interface CancellationStep { from: string | null; chargePercent: number; chargeCents: number }
export interface PublicRate {
  ratePlanId: string; ratePlan: string; mealPlan: string | null; totalCents: number; accommodationCents: number;
  vatCents: number; levyCents: number; nights: number; perNightCents: number; cancellation: CancellationStep[];
  noShowChargeCents: number; policy: string | null;
}
export interface PublicRoomType {
  id: string; name: string; description: string | null; maxOccupancy: number;
  beds: { type: string; count: number }[]; amenities: string[]; sizeSqm: number | null;
}
export interface Offer extends PublicRoomType { roomsLeft: number; rates: PublicRate[]; reason: string | null }

export interface Site {
  matchedBy: 'domain' | 'vendor';
  slug: string;
  property: {
    name: string; type: string; description: string | null; place: string | null; email: string | null; phone: string | null;
    checkInTime: string; checkOutTime: string; today: string; tourismLevy: boolean;
  };
  headline: string | null; intro: string | null; brandColor: string | null; terms: string | null;
  payment: SitePayment; depositPercent: number | null; holdMinutes: number; minLeadDays: number; maxAdvanceDays: number;
  roomTypes: PublicRoomType[];
  plans: { id: string; name: string; description: string | null; mealPlan: string | null; policy: string | null; policyDescription: string | null }[];
}
export type SiteAnswer = Site | { choose: { slug: string; name: string }[] };

export interface Search {
  checkIn: string; checkOut: string; adults: number; children: number; nights: number; problems: string[]; offers: Offer[];
}

export interface Booked {
  reference: string; status: string; totalCents: number; holdExpiresAt: string | null; checkIn: string; checkOut: string;
  roomType: string; ratePlan: string | null;
  payment: { purpose: 'deposit' | 'guarantee'; amountCents: number; status: string; payToken: string | null } | null;
}

export interface BookInput {
  requestKey: string; roomTypeId: string; ratePlanId: string; checkIn: string; checkOut: string; adults: number; children: number;
  expectedTotalCents: number; guestName: string; guestEmail: string; guestPhone: string; notes?: string;
  acceptTerms: boolean; marketingConsent?: boolean;
}

/**
 * The guest's calls carry no session, even when a member of staff tries
 * their own site in a signed-in browser: the site must behave for them
 * exactly as for a guest.
 */
async function pub<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, { ...init, headers: { 'Content-Type': 'application/json', ...(init.headers || {}) } });
  const text = await res.text();
  const body = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const msg = Array.isArray(body?.message) ? body.message.join(' ') : body?.message;
    const err = new Error(res.status === 429 ? 'Too many tries just now. Please wait a minute and try again.' : msg || `Something went wrong (${res.status}).`) as Error & { status?: number; code?: string; totalCents?: number };
    err.status = res.status;
    if (body?.code) err.code = body.code;
    if (typeof body?.totalCents === 'number') err.totalCents = body.totalCents;
    throw err;
  }
  return body as T;
}

const qs = (o: Record<string, string | number | undefined | null>) =>
  new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)])).toString();

export const bookingSite = {
  site: (site: string, property?: string | null) => pub<SiteAnswer>(`/public/booking/site?${qs({ site, property })}`),
  search: (site: string, property: string | null, s: { checkIn: string; checkOut: string; adults: number; children: number }) =>
    pub<Search>(`/public/booking/availability?${qs({ site, property, ...s })}`),
  book: (site: string, property: string | null, input: BookInput) =>
    pub<Booked>('/public/booking/reservations', { method: 'POST', body: JSON.stringify({ site, property: property ?? undefined, ...input }) }),
};

export interface SiteSettings {
  id: string | null; propertyId: string; enabled: boolean; slug: string; domain: string | null; headline: string | null;
  intro: string | null; brandColor: string | null; terms: string | null; payment: SitePayment; holdMinutes: number;
  minLeadDays: number; maxAdvanceDays: number; addresses: string[]; preview: string;
  dns: { host: string; also: string[]; pointTo: string } | null; warnings: string[];
}
export type SiteSettingsInput = Partial<Omit<SiteSettings, 'id' | 'propertyId' | 'addresses' | 'preview' | 'dns' | 'warnings'>>;

export const bookingSettings = {
  get: (propertyId: string) => req<SiteSettings>(`/properties/${propertyId}/booking-site`),
  save: (propertyId: string, input: SiteSettingsInput) =>
    req<SiteSettings>(`/properties/${propertyId}/booking-site`, { method: 'PUT', body: JSON.stringify(input) }),
};
