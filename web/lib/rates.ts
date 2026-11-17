'use client';
import { req } from './api';

export const MEAL_PLANS = [
  { value: 'room_only', label: 'Room only' },
  { value: 'bed_and_breakfast', label: 'Bed and breakfast' },
  { value: 'half_board', label: 'Half board' },
  { value: 'full_board', label: 'Full board' },
] as const;
export type MealPlan = (typeof MEAL_PLANS)[number]['value'];
export const mealPlanLabel = (v: string) => MEAL_PLANS.find((m) => m.value === v)?.label ?? v;

export interface Tier { daysBefore: number; chargePercent: number }
export interface Policy {
  id: string; propertyId: string; name: string; description: string | null; nonRefundable: boolean; tiers: Tier[];
  noShowChargePercent: number;
}
export interface RatePlan {
  id: string; propertyId: string; name: string; code: string | null; description: string | null; mealPlan: MealPlan;
  cancellationPolicyId: string | null; minStay: number; maxStay: number | null; active: boolean; sortOrder: number;
}
export interface Season {
  id: string; propertyId: string; name: string; startDate: string; endDate: string; priority: number; minStay: number | null;
  closedToArrival: boolean; closedToDeparture: boolean; stopSell: boolean;
}
export interface Price {
  id: string; ratePlanId: string; roomTypeId: string; seasonId: string | null; nightlyCents: number; baseOccupancy: number;
  extraAdultCents: number; extraChildCents: number;
}
export interface RatesBundle {
  property: { id: string; name: string; timezone: string; tourismLevyBps: number; status: string };
  roomTypes: { id: string; name: string; code: string | null; maxOccupancy: number }[];
  policies: Policy[]; plans: RatePlan[]; seasons: Season[]; prices: Price[];
}
export interface QuoteResult {
  ratePlanId: string; ratePlan: string; available: boolean; problems: string[]; nights: { date: string; season: string | null; cents: number }[];
  minStay: number; accommodationCents: number; vatCents: number; levyCents: number; totalCents: number;
  cancellation: { from: string | null; chargePercent: number; chargeCents: number }[]; noShowChargeCents: number;
}

const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

export const rates = {
  bundle: (propertyId: string) => req<RatesBundle>(`/rates?propertyId=${encodeURIComponent(propertyId)}`),
  createPolicy: (b: Partial<Policy>) => req<Policy>('/cancellation-policies', json('POST', b)),
  updatePolicy: (id: string, b: Partial<Policy>) => req<Policy>(`/cancellation-policies/${id}`, json('PATCH', b)),
  removePolicy: (id: string) => req(`/cancellation-policies/${id}`, { method: 'DELETE' }),
  createPlan: (b: Partial<RatePlan>) => req<RatePlan>('/rate-plans', json('POST', b)),
  updatePlan: (id: string, b: Partial<RatePlan>) => req<RatePlan>(`/rate-plans/${id}`, json('PATCH', b)),
  removePlan: (id: string) => req(`/rate-plans/${id}`, { method: 'DELETE' }),
  createSeason: (b: Partial<Season>) => req<Season>('/seasons', json('POST', b)),
  updateSeason: (id: string, b: Partial<Season>) => req<Season>(`/seasons/${id}`, json('PATCH', b)),
  removeSeason: (id: string) => req(`/seasons/${id}`, { method: 'DELETE' }),
  putPrice: (b: Omit<Price, 'id'>) => req<Price>('/rate-prices', json('PUT', b)),
  removePrice: (id: string) => req(`/rate-prices/${id}`, { method: 'DELETE' }),
  quote: (b: { roomTypeId: string; checkIn: string; checkOut: string; adults: number; children: number; ratePlanId?: string }) =>
    req<{ roomTypeId: string; quotes: QuoteResult[] }>('/quotes', json('POST', b)),
};

const ZAR = new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' });
const ZAR_WHOLE = new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR', maximumFractionDigits: 0, minimumFractionDigits: 0 });

/** "R 3 200" for whole rand, "R 3 200,50" otherwise: boutique prices are usually round. */
export const rand = (cents: number) => (cents % 100 === 0 ? ZAR_WHOLE : ZAR).format(cents / 100);

/** Plain rand for an input box: "3200" or "3200,50". */
export const randInput = (cents: number | null | undefined) =>
  cents == null ? '' : cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2).replace('.', ',');

/**
 * Rand as typed by a South African ("3 200", "R3200", "3200,50", "3200.50")
 * to cents. null when it is not a positive amount.
 */
export function parseRand(s: string): number | null {
  const t = s.replace(/[R\s ]/gi, '').replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const c = Math.round(Number(t) * 100);
  return c > 0 ? c : null;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const shortDate = (s: string | null) => {
  if (!s) return '';
  const [y, m, d] = s.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
};
export const isoAdd = (s: string, days: number) => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};
