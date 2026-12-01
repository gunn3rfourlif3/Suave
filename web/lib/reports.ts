'use client';
import { req } from './api';
import { SOURCES } from './reservations';

export interface Totals {
  availableNights: number; soldNights: number; unpricedNights: number; revenueCents: number;
  occupancyBps: number; adrCents: number; revparCents: number;
}
export interface NightRow { date: string; available: number; sold: number; unpriced: number; revenueCents: number }
export interface Performance {
  property: { id: string; name: string; today: string };
  from: string; to: string;
  totals: Totals;
  nights: NightRow[];
  byRoomType: Array<Totals & { roomTypeId: string; name: string }>;
  bySource: Array<{ source: string; stays: number; nights: number; revenueCents: number }>;
}
export interface PacePoint {
  daysBefore: number; asOf: string; roomNights: number; revenueCents: number; lastYearRoomNights: number; lastYearRevenueCents: number;
}
export interface Pace {
  property: { id: string; name: string; today: string };
  from: string; to: string; lastYear: { from: string; to: string }; lead: number;
  points: PacePoint[];
  onBooks: { roomNights: number; revenueCents: number; lastYearRoomNights: number; lastYearRevenueCents: number } | null;
  pickup7: number | null;
}

const qs = (o: Record<string, string | number>) => new URLSearchParams(Object.entries(o).map(([k, v]) => [k, String(v)])).toString();

export const reports = {
  performance: (propertyId: string, from: string, to: string) => req<Performance>(`/reports/performance?${qs({ propertyId, from, to })}`),
  pace: (propertyId: string, from: string, to: string, lead = 90) => req<Pace>(`/reports/pace?${qs({ propertyId, from, to, lead })}`),
};

export const sourceName = (s: string) => SOURCES.find((x) => x.value === s)?.label ?? s;

/** 7250 basis points → "72,5%" (en-ZA decimal comma, like rand()). */
export const pct = (bps: number) => `${(bps / 100).toLocaleString('en-ZA', { maximumFractionDigits: 1 })}%`;

const pad = (n: number) => String(n).padStart(2, '0');
const iso = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);

/** Report windows, [from, to) like a stay, counted from the property's today. */
export function presets(today: string): Array<{ key: string; label: string; from: string; to: string }> {
  const [y, m] = today.split('-').map(Number);
  const add = (s: string, n: number) => {
    const [a, b, c] = s.split('-').map(Number);
    return iso(a, b - 1, c + n);
  };
  return [
    { key: 'this-month', label: 'This month', from: `${y}-${pad(m)}-01`, to: iso(y, m, 1) },
    { key: 'last-month', label: 'Last month', from: iso(y, m - 2, 1), to: `${y}-${pad(m)}-01` },
    { key: 'next-month', label: 'Next month', from: iso(y, m, 1), to: iso(y, m + 1, 1) },
    { key: 'next-30', label: 'Next 30 nights', from: today, to: add(today, 30) },
    { key: 'last-30', label: 'Last 30 nights', from: add(today, -30), to: today },
  ];
}
