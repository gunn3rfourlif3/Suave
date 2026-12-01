'use client';
import { req } from './api';
import type { ReservationStatus } from './reservation-status';

/** Labels for the API's guest vocabulary (src/modules/guests/guest.rules.ts); display only. */
export const OCCASION_KINDS = [
  { value: 'birthday', label: 'Birthday' },
  { value: 'anniversary', label: 'Anniversary' },
  { value: 'honeymoon', label: 'Honeymoon' },
  { value: 'celebration', label: 'Celebration' },
  { value: 'other', label: 'Occasion' },
] as const;
export type OccasionKind = (typeof OCCASION_KINDS)[number]['value'];
export const occasionLabel = (k: string) => OCCASION_KINDS.find((o) => o.value === k)?.label ?? k;

export const ID_KINDS = [
  { value: 'sa_id', label: 'SA ID number' },
  { value: 'passport', label: 'Passport' },
  { value: 'other', label: 'Other document' },
] as const;
export type IdKind = (typeof ID_KINDS)[number]['value'];
export const idKindLabel = (k: string | null) => ID_KINDS.find((o) => o.value === k)?.label ?? '';

export const CONSENT_METHODS = [
  { value: 'verbal', label: 'Told us in person or by phone' },
  { value: 'written', label: 'Signed a form' },
  { value: 'email', label: 'By email' },
  { value: 'online', label: 'Online, when booking' },
] as const;
export type ConsentMethod = (typeof CONSENT_METHODS)[number]['value'];

/** Default wording the desk reads to the guest. Kept in step with SPECIAL_CONSENT_WORDING in the API. */
export const SPECIAL_CONSENT_WORDING =
  'I agree that the property may keep my allergy, dietary, health and accessibility notes to look after me during my stays, and that I can ask for them to be removed at any time.';
export const MARKETING_WORDING = 'I would like to hear from the property about offers and news by email or WhatsApp.';

export const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export interface GuestSummary {
  id: string; name: string; preferredName: string | null; email: string | null; phone: string | null; country: string | null;
  vip: boolean; tags: string[]; stays: number; lastStay: string | null; nextStay: string | null;
}

export interface Special { allergies?: string; dietary?: string; health?: string; accessibility?: string }
export interface Occasion { id: string; kind: OccasionKind; month: number; day: number; year: number | null; note: string | null }
export interface Consent { purpose: 'special_information' | 'marketing'; granted: boolean; method: ConsentMethod | null; wording: string | null; at: string; actor: string | null }
export interface GuestStay {
  id: string; reference: string; status: ReservationStatus; checkIn: string; checkOut: string; nights: number; adults: number;
  children: number; totalCents: number; source: string; roomName: string; roomTypeName: string; propertyName: string; propertyId: string;
}

export interface Guest {
  id: string; name: string; preferredName: string | null; email: string | null; phone: string | null; country: string | null;
  language: string | null; company: string | null; vip: boolean; vipNote: string | null; tags: string[]; preferences: string[];
  notes: string | null; identityKind: IdKind | null; identityLast4: string | null; specialConsentAt: string | null;
  marketingConsent: boolean; marketingConsentAt: string | null; createdAt: string; special: Special | null;
  /** Set once the profile's personal information has been erased (POPIA); it is then read-only. */
  erasedAt: string | null; erasedReason: string | null;
  occasions: Occasion[]; consents: Consent[]; stays: GuestStay[];
  stats: { stays: number; nights: number; spentCents: number; cancelled: number; noShows: number };
}

export type GuestInput = Partial<Pick<Guest, 'name' | 'preferredName' | 'email' | 'phone' | 'country' | 'language' | 'company' | 'vip' | 'vipNote' | 'tags' | 'preferences' | 'notes'>>;
/** Mirrors the API's RetentionPolicy (src/modules/retention/retention.rules.ts). */
export interface RetentionPolicy { careNotesDays: number; identityDays: number; guestDays: number; enquiryDays: number; otpHours: number }

/** "1827 days" reads better as "5 years". */
export function retentionSpan(days: number): string {
  if (days >= 365 && days % 365 <= 2) return `${Math.round(days / 365)} year${Math.round(days / 365) === 1 ? '' : 's'}`;
  return `${days} day${days === 1 ? '' : 's'}`;
}

export interface Identity { kind: IdKind; number: string; country: string | null; expires: string | null }

const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

export const guests = {
  list: (q = '', vip = false) => {
    const p = new URLSearchParams();
    if (q.trim()) p.set('q', q.trim());
    if (vip) p.set('vip', 'true');
    return req<GuestSummary[]>(`/guests?${p.toString()}`);
  },
  get: (id: string) => req<Guest>(`/guests/${id}`),
  /** Owners and managers; refused while a stay is live or a folio open. Cannot be undone. */
  erase: (id: string, reason: string) =>
    req<{ id: string; erased: true; stays: number; messages: number; deliveries: number }>(`/guests/${id}/erase`, json('POST', { reason })),
  retentionPolicy: () => req<RetentionPolicy>('/retention/policy'),
  create: (b: GuestInput) => req<Guest>('/guests', json('POST', b)),
  update: (id: string, b: GuestInput) => req<Guest>(`/guests/${id}`, json('PATCH', b)),
  setIdentity: (id: string, b: { kind: IdKind; number: string; country?: string | null; expires?: string | null }) =>
    req<Guest>(`/guests/${id}/identity`, json('PUT', b)),
  revealIdentity: (id: string) => req<Identity | null>(`/guests/${id}/identity`),
  clearIdentity: (id: string) => req<Guest>(`/guests/${id}/identity`, { method: 'DELETE' }),
  setSpecial: (id: string, b: Special & { consent?: { method: ConsentMethod; wording: string } }) =>
    req<Guest>(`/guests/${id}/special`, json('PUT', b)),
  withdrawSpecial: (id: string, note?: string) => req<Guest>(`/guests/${id}/special/withdraw`, json('POST', { note })),
  marketing: (id: string, b: { consent: boolean; method?: ConsentMethod; wording?: string }) =>
    req<Guest>(`/guests/${id}/marketing`, json('PUT', b)),
  addOccasion: (id: string, b: { kind: OccasionKind; month: number; day: number; year?: number | null; note?: string | null }) =>
    req<Guest>(`/guests/${id}/occasions`, json('POST', b)),
  removeOccasion: (id: string, occasionId: string) => req<Guest>(`/guests/${id}/occasions/${occasionId}`, { method: 'DELETE' }),
};

export interface TodayStay {
  id: string; reference: string; status: ReservationStatus; guestName: string; guestId: string | null; roomName: string;
  checkIn: string; checkOut: string; adults: number; children: number; vip: boolean;
}
export interface TodayData {
  property: { id: string; name: string; timezone: string };
  today: string;
  tiles: {
    arrivals: { total: number; checkedIn: number };
    departures: { total: number; checkedOut: number };
    inHouse: { rooms: number; sellable: number; occupancyPct: number; guests: number };
    needsYou: number;
  };
  needsYou: { kind: string; reservationId: string; reference: string; guestName: string; text: string }[];
  moments: { guestId: string; guestName: string; reservationId: string; roomName: string; date: string; kind: string; title: string; detail: string }[];
  arrivals: TodayStay[];
  departures: TodayStay[];
}
export const today = (propertyId: string) => req<TodayData>(`/today?propertyId=${propertyId}`);

/** "Thandi" for a greeting, else the first word of the name. */
export const callName = (g: { preferredName?: string | null; name: string }) => g.preferredName?.trim() || g.name.trim().split(/\s+/)[0];
/** Owners and managers may read a full document number back. Display only; the API refuses the rest. */
export { canEditInventory as canRevealIdentity } from './inventory';
