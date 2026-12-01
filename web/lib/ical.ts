'use client';
import { req } from './api';

export type FeedSource = 'airbnb' | 'booking_com' | 'other';
export type ExportChannel = 'all' | 'airbnb' | 'booking_com';

/** Hand copy of SOURCE_LABELS in src/modules/ical/ical.rules.ts (test/web-ical.spec.ts pins it). */
export const SOURCE_LABELS: Record<FeedSource, string> = { airbnb: 'Airbnb', booking_com: 'Booking.com', other: 'Other calendar' };
export const FEED_SOURCES: FeedSource[] = ['airbnb', 'booking_com', 'other'];

export const EXPORT_LABELS: Record<ExportChannel, { label: string; hint: string }> = {
  airbnb: { label: 'For Airbnb', hint: 'Paste into Airbnb: Calendar → Availability → Connect calendars → Import calendar.' },
  booking_com: { label: 'For Booking.com', hint: 'Paste into the Extranet: Rates & Availability → Sync calendars → Import calendar.' },
  all: { label: 'Any other calendar', hint: 'For any other channel or your own calendar app.' },
};

/** Preselects the channel from the address; the person can still change it. Mirrors sourceFromUrl. */
export function sourceFromUrl(url: string): FeedSource {
  let host = '';
  try { host = new URL(url).hostname.toLowerCase(); } catch { return 'other'; }
  if (/(^|\.)airbnb\.[a-z.]+$/.test(host)) return 'airbnb';
  if (/(^|\.)booking\.com$/.test(host)) return 'booking_com';
  return 'other';
}

export interface IcalRoom {
  id: string; name: string; active: boolean; roomTypeName: string;
  exports: Record<ExportChannel, string> | null;
}
export interface IcalFeed {
  id: string; roomId: string; roomName: string; source: FeedSource; sourceLabel: string; name: string | null; url: string;
  enabled: boolean; lastAttemptAt: string | null; lastSyncedAt: string | null; lastStatus: 'ok' | 'error' | null;
  lastError: string | null; lastEventCount: number | null; booked: number; conflicts: number; echoes: number;
}
export interface IcalConflict {
  id: string; feedId: string; source: FeedSource; sourceLabel: string; roomId: string; roomName: string; checkIn: string;
  checkOut: string; summary: string | null; kind: 'reservation' | 'block'; note: string | null; firstSeenAt: string;
  withId: string | null; withReference: string | null; withGuestName: string | null; withCheckIn: string | null;
  withCheckOut: string | null; withSource: string | null; reservationId: string | null;
}
export interface IcalOverview {
  property: { id: string; name: string };
  canManage: boolean;
  rooms: IcalRoom[];
  feeds: IcalFeed[];
  conflicts: IcalConflict[];
}
export interface SyncResult {
  ok: boolean; error: string | null; events: number; imported: number; moved: number; cancelled: number; conflicts: number;
  echoes: number; unchanged: number; skipped: number;
}

const json = (method: string, body?: unknown): RequestInit => ({ method, body: body === undefined ? undefined : JSON.stringify(body) });

export const ical = {
  overview: (propertyId: string) => req<IcalOverview>(`/ical?propertyId=${propertyId}`),
  addFeed: (body: { roomId: string; source: FeedSource; url: string; name?: string }) =>
    req<{ id: string; sync: SyncResult }>('/ical/feeds', json('POST', body)),
  updateFeed: (id: string, body: Partial<{ source: FeedSource; url: string; name: string; enabled: boolean }>) =>
    req(`/ical/feeds/${id}`, json('PATCH', body)),
  sync: (id: string) => req<SyncResult>(`/ical/feeds/${id}/sync`, json('POST')),
  dismiss: (id: string) => req(`/ical/events/${id}/dismiss`, json('POST')),
  rotate: (roomId: string) => req<{ exports: Record<ExportChannel, string> }>(`/ical/rooms/${roomId}/rotate`, json('POST')),
};

/** "3 imported, 1 conflict" — only what happened. */
export function syncSummary(r: SyncResult): string {
  if (!r.ok) return r.error ?? 'The calendar could not be read.';
  const parts = [
    r.imported && `${r.imported} imported`,
    r.moved && `${r.moved} moved`,
    r.cancelled && `${r.cancelled} cancelled`,
    r.conflicts && `${r.conflicts} conflict${r.conflicts === 1 ? '' : 's'}`,
  ].filter(Boolean);
  return parts.length ? `Synced: ${parts.join(', ')}.` : `Synced: nothing new (${r.events} event${r.events === 1 ? '' : 's'} in the calendar).`;
}
