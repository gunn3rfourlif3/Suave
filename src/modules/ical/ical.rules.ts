import { addDays, nightsBetween, parseDate } from '../rates/quote.engine';

/**
 * iCal sync, pure so test/ical-rules.spec.ts can pin it: reading an OTA's
 * calendar, writing Suave's, and deciding what each event in a feed means
 * for the room.
 *
 * The hard part is not parsing, it is loops. Suave exports a room's bookings
 * to Airbnb and Booking.com, and each of them exports its calendar back,
 * including the dates Suave's own feed closed. Read naively, every Suave
 * booking would come back as a "new" OTA booking on top of itself. Two rules
 * stop that:
 *  1. Each channel gets its own export (`exportFor`) that leaves out the
 *     bookings that came from that channel, so nothing is sent back to where
 *     it came from and a stale block cannot keep itself alive.
 *  2. A block in an OTA's feed that lies wholly under Suave's own bookings of
 *     the room is an echo of Suave's export, not a booking (`planEvent`).
 * Anything else that overlaps a booking is a conflict for a person: the
 * database will not hold both, and guessing which guest loses is not ours.
 */

export type FeedSource = 'airbnb' | 'booking_com' | 'other';
export const FEED_SOURCES: FeedSource[] = ['airbnb', 'booking_com', 'other'];
export const SOURCE_LABELS: Record<FeedSource, string> = { airbnb: 'Airbnb', booking_com: 'Booking.com', other: 'Other calendar' };

export type EventKind = 'reservation' | 'block';
export type EventState = 'booked' | 'conflict' | 'echo' | 'dismissed' | 'removed';

/** Where an export is going: a channel's own feed leaves out what came from it. */
export type ExportChannel = 'all' | 'airbnb' | 'booking_com';
export const EXPORT_CHANNELS: ExportChannel[] = ['all', 'airbnb', 'booking_com'];

export interface ParsedEvent {
  uid: string;
  /** First night, YYYY-MM-DD. */
  start: string;
  /** Departure day (exclusive), YYYY-MM-DD. */
  end: string;
  summary: string;
  cancelled: boolean;
}

export interface ParseResult {
  /** False when the body is not an iCalendar at all (an error page, a login screen). */
  calendar: boolean;
  events: ParsedEvent[];
  /** VEVENTs that could not be read (no usable dates). */
  skipped: number;
}

const MAX_NIGHTS = 366;

/** RFC 5545 §3.1: a line beginning with a space or tab continues the one before. */
function unfold(text: string): string[] {
  return text.replace(/\r\n|\r/g, '\n').replace(/\n[ \t]/g, '').split('\n');
}

/** RFC 5545 §3.3.11 TEXT: \\ \; \, \n. */
export function unescapeText(s: string): string {
  return s.replace(/\\([\\;,nN])/g, (_, c: string) => (c === 'n' || c === 'N' ? '\n' : c));
}

export function escapeText(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

/**
 * The date a DTSTART/DTEND names. Lodging calendars use VALUE=DATE; a
 * date-time is read as the date it is written in (its local day), because a
 * check-in at 14:00 on the 3rd is a night on the 3rd whatever the zone.
 */
function icalDate(value: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T\d{6}Z?)?$/.exec(value.trim());
  if (!m) return null;
  const d = `${m[1]}-${m[2]}-${m[3]}`;
  return parseDate(d) === null ? null : d;
}

/** DURATION in days or weeks, the only kind a lodging calendar has reason to use. */
function durationDays(value: string): number | null {
  const m = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T.*)?$/.exec(value.trim());
  if (!m || (!m[1] && !m[2])) return null;
  return Number(m[1] ?? 0) * 7 + Number(m[2] ?? 0);
}

export function parseIcal(text: string): ParseResult {
  const lines = unfold(text ?? '');
  const calendar = lines.some((l) => l.trim().toUpperCase() === 'BEGIN:VCALENDAR')
    && lines.some((l) => l.trim().toUpperCase() === 'END:VCALENDAR');
  const events: ParsedEvent[] = [];
  let skipped = 0;
  let cur: Record<string, string> | null = null;

  for (const raw of lines) {
    const line = raw.trimEnd();
    const upper = line.toUpperCase();
    if (upper === 'BEGIN:VEVENT') { cur = {}; continue; }
    if (upper === 'END:VEVENT') {
      if (cur) {
        const e = toEvent(cur);
        if (e) events.push(e); else skipped++;
      }
      cur = null;
      continue;
    }
    if (!cur) continue;
    const colon = line.indexOf(':');
    if (colon < 1) continue;
    // Parameters (;VALUE=DATE, ;TZID=…) do not change which day it is.
    const name = line.slice(0, colon).split(';')[0].toUpperCase();
    if (!(name in cur)) cur[name] = line.slice(colon + 1);
  }
  return { calendar, events, skipped };
}

function toEvent(p: Record<string, string>): ParsedEvent | null {
  const start = p.DTSTART ? icalDate(p.DTSTART) : null;
  if (!start) return null;
  let end = p.DTEND ? icalDate(p.DTEND) : null;
  if (!end && p.DURATION) {
    const n = durationDays(p.DURATION);
    if (n) end = addDays(start, n);
  }
  // RFC 5545: a DATE start with neither end nor duration is one day long.
  if (!end && !p.DTEND) end = addDays(start, 1);
  if (!end) return null;
  const n = nightsBetween(start, end);
  if (n < 1 || n > MAX_NIGHTS) return null;
  const uid = unescapeText(p.UID ?? '').trim().slice(0, 500) || `no-uid:${start}:${end}`;
  return {
    uid,
    start,
    end,
    summary: unescapeText(p.SUMMARY ?? '').trim().slice(0, 200),
    cancelled: (p.STATUS ?? '').trim().toUpperCase() === 'CANCELLED',
  };
}

/**
 * Whether an event is a guest's booking or dates closed for another reason.
 * Airbnb says "Reserved" for a booking and "Airbnb (Not available)" for
 * anything else, including dates other calendars closed. Booking.com writes
 * "CLOSED - Not available" for both, so every Booking.com event is read as a
 * block: imported to keep the room closed, but an echo when Suave's own
 * bookings already cover it.
 */
export function eventKind(source: FeedSource, summary: string): EventKind {
  if (source === 'booking_com') return 'block';
  return /not available|unavailable|blocked|closed/i.test(summary) ? 'block' : 'reservation';
}

/** The name the imported booking carries: no guest names come through iCal. */
export function importedGuestName(source: FeedSource, kind: EventKind): string {
  const label = SOURCE_LABELS[source];
  return kind === 'block' ? `Closed on ${label}` : `${label} guest`;
}

// ---- deciding what an event means ----

export interface RoomBooking {
  id: string;
  reference: string;
  checkIn: string;
  checkOut: string;
}

export interface KnownEvent {
  id: string;
  uid: string;
  checkIn: string;
  checkOut: string;
  state: EventState;
  reservationId: string | null;
  /** Status and dates of the booking it made, when it made one. */
  reservationStatus: string | null;
  reservationCheckIn?: string | null;
  reservationCheckOut?: string | null;
}

export type Plan =
  | { action: 'import'; kind: EventKind }
  | { action: 'move'; kind: EventKind }
  | { action: 'keep'; state: EventState }
  | { action: 'echo'; kind: EventKind }
  | { action: 'conflict'; kind: EventKind; with: RoomBooking; note: string }
  | { action: 'skip' };

const overlaps = (a: { checkIn: string; checkOut: string }, b: { checkIn: string; checkOut: string }) =>
  a.checkIn < b.checkOut && b.checkIn < a.checkOut;

/** Whether every night of [checkIn, checkOut) is under one of the bookings. */
export function covered(stay: { checkIn: string; checkOut: string }, bookings: RoomBooking[]): boolean {
  for (let d = stay.checkIn; d < stay.checkOut; d = addDays(d, 1)) {
    if (!bookings.some((b) => b.checkIn <= d && d < b.checkOut)) return false;
  }
  return true;
}

const STARTED = ['checked_in', 'checked_out', 'no_show'];

/**
 * What to do with one event the feed lists now. `others` are the room's
 * active bookings that this event did not make (Suave's own and other
 * feeds'), `known` is what Suave recorded for this UID before.
 *
 * - A stay that has begun, or one a person cancelled in Suave, belongs to
 *   the desk now: the feed no longer moves it.
 * - A dismissed conflict stays dismissed until the OTA changes its dates.
 * - An event over a booking is an echo if it is a block wholly beneath
 *   Suave's bookings, otherwise a conflict naming the booking in the way.
 * - Past events are skipped: OTAs list them for a while, and they cannot be
 *   sold any more.
 */
export function planEvent(i: {
  event: ParsedEvent; source: FeedSource; known: KnownEvent | null; others: RoomBooking[]; today: string;
}): Plan {
  const { event, known } = i;
  const kind = eventKind(i.source, event.summary);
  const stay = { checkIn: event.start, checkOut: event.end };
  const sameDates = !!known && known.checkIn === event.start && known.checkOut === event.end;

  // An event that made a booking (still booked, or a move the room refused).
  if (known?.reservationId && (known.state === 'booked' || known.state === 'conflict')) {
    const status = known.reservationStatus ?? '';
    const inPlace = known.reservationCheckIn === event.start && known.reservationCheckOut === event.end;
    if (STARTED.includes(status) || status === 'cancelled' || inPlace || event.end <= i.today) return { action: 'keep', state: 'booked' };
    const hit = i.others.find((b) => overlaps(b, stay));
    if (hit) {
      return { action: 'conflict', kind, with: hit, note: `${SOURCE_LABELS[i.source]} moved this stay onto nights ${hit.reference} already holds. The booking keeps its old dates until that is cleared.` };
    }
    return { action: 'move', kind };
  }

  if (event.end <= i.today) return known ? { action: 'keep', state: known.state } : { action: 'skip' };
  if (known?.state === 'dismissed' && sameDates) return { action: 'keep', state: 'dismissed' };

  const hits = i.others.filter((b) => overlaps(b, stay));
  if (!hits.length) return { action: 'import', kind };
  if (kind === 'block' && covered(stay, i.others)) return { action: 'echo', kind };
  const first = hits.slice().sort((a, b) => (a.checkIn < b.checkIn ? -1 : 1))[0];
  const what = kind === 'reservation' ? 'a booking' : 'closed dates';
  return {
    action: 'conflict', kind, with: first,
    note: `${SOURCE_LABELS[i.source]} has ${what} on nights ${first.reference} already holds. Move one of them, then sync again.`,
  };
}

/**
 * What to do with an event Suave knew that the feed no longer lists. A
 * future booking it made is cancelled (the OTA cancelled it); one that has
 * begun or is past is left alone, because OTAs drop old events from their
 * feeds and that is not a cancellation.
 */
export function planMissing(known: KnownEvent, today: string): 'cancel' | 'remove' | 'keep' {
  if (known.state === 'removed') return 'keep';
  if (known.checkOut <= today) return 'keep';
  if (known.reservationId && (known.state === 'booked' || known.state === 'conflict')) {
    const s = known.reservationStatus ?? '';
    if (STARTED.includes(s)) return 'keep';
    return s === 'cancelled' ? 'remove' : 'cancel';
  }
  return 'remove';
}

/**
 * A feed that answered but did not look like a calendar must change
 * nothing: an error page read as "no events" would cancel every imported
 * booking.
 */
export function feedProblem(r: ParseResult): string | null {
  if (!r.calendar) return 'The address did not return a calendar. Check it is the export (iCal) link.';
  return null;
}

// ---- writing Suave's calendar ----

export interface ExportStay {
  id: string;
  checkIn: string;
  checkOut: string;
  source: string;
  status: string;
}

export interface ExportEvent {
  uid: string;
  start: string;
  end: string;
  summary: string;
}

const EXPORT_STATUSES = ['hold', 'confirmed', 'checked_in'];

/**
 * The events a channel's calendar carries: the room's active bookings,
 * except those that came from that channel (rule 1 above), and the time the
 * room is out of order. No names, ever: the calendar goes to a third party.
 */
export function exportFor(i: {
  channel: ExportChannel; stays: ExportStay[]; outOfOrder: { from: string; until: string | null } | null; today: string;
  host: string;
}): ExportEvent[] {
  const out: ExportEvent[] = [];
  for (const s of i.stays) {
    if (!EXPORT_STATUSES.includes(s.status)) continue;
    if (s.checkOut <= addDays(i.today, -30)) continue;
    if (i.channel !== 'all' && s.source === i.channel) continue;
    out.push({ uid: `${s.id}@${i.host}`, start: s.checkIn, end: s.checkOut, summary: 'Reserved' });
  }
  if (i.outOfOrder) {
    const from = i.outOfOrder.from > i.today ? i.outOfOrder.from : i.today;
    // Until further notice: closed for a year, re-sent every time the OTA fetches.
    const until = i.outOfOrder.until ?? addDays(i.today, 365);
    if (until > from) out.push({ uid: `out-of-order-${from}@${i.host}`, start: from, end: until, summary: 'Not available' });
  }
  return out.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
}

/** RFC 5545 §3.1: lines of at most 75 octets, continued with a space. */
export function fold(line: string): string {
  const bytes = Buffer.from(line, 'utf8');
  if (bytes.length <= 75) return line;
  const parts: string[] = [];
  let cur = '';
  let len = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch, 'utf8');
    const limit = parts.length ? 74 : 75;
    if (len + n > limit) { parts.push(cur); cur = ''; len = 0; }
    cur += ch;
    len += n;
  }
  parts.push(cur);
  return parts.join('\r\n ');
}

const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const dateValue = (s: string) => s.replace(/-/g, '');

export function buildIcal(i: { name: string; events: ExportEvent[]; now: Date }): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Suave//Calendar sync//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeText(i.name)}`,
  ];
  for (const e of i.events) {
    lines.push(
      'BEGIN:VEVENT',
      `UID:${escapeText(e.uid)}`,
      `DTSTAMP:${stamp(i.now)}`,
      `DTSTART;VALUE=DATE:${dateValue(e.start)}`,
      `DTEND;VALUE=DATE:${dateValue(e.end)}`,
      `SUMMARY:${escapeText(e.summary)}`,
      'TRANSP:OPAQUE',
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

// ---- feed addresses ----

/** The channel an address belongs to, to preselect it; the person still chooses. */
export function sourceFromUrl(url: string): FeedSource {
  let host = '';
  try { host = new URL(url).hostname.toLowerCase(); } catch { return 'other'; }
  if (/(^|\.)airbnb\.[a-z.]+$/.test(host)) return 'airbnb';
  if (/(^|\.)booking\.com$/.test(host)) return 'booking_com';
  return 'other';
}

/**
 * Whether Suave will fetch an address. https only in production (an OTA's
 * export is a secret and should not travel in clear), no credentials in the
 * address, no IP literals on private ranges; the fetcher checks the
 * resolved addresses again, because a name can point anywhere.
 */
export function feedUrlProblem(raw: string, o: { allowHttp?: boolean } = {}): string | null {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return 'That is not a web address.'; }
  if (u.protocol !== 'https:' && !(o.allowHttp && u.protocol === 'http:')) return 'Use the https:// address the channel gives you.';
  if (u.username || u.password) return 'The address must not contain a user name or password.';
  if (u.port && u.port !== '443' && !o.allowHttp) return 'Use the address as the channel gives it, without a port.';
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (isIpLiteral(host) && isPrivateAddress(host) && !o.allowHttp) return 'That address is on a private network.';
  if (!host.includes('.') && !o.allowHttp) return 'Use the full address the channel gives you.';
  return null;
}

/** Shows enough of an address to recognise it, not enough to read the calendar. */
export function maskUrl(raw: string): string {
  try {
    const u = new URL(raw);
    const tail = (u.pathname + u.search).replace(/\/$/, '');
    return `${u.protocol}//${u.hostname}${tail.length > 10 ? `/…${tail.slice(-4)}` : tail}`;
  } catch {
    return '…';
  }
}

const isIpLiteral = (h: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':');

/** Loopback, private, link-local, CGNAT, multicast and reserved ranges, v4 and v6. */
export function isPrivateAddress(ip: string): boolean {
  const h = ip.toLowerCase().replace(/^\[|\]$/g, '');
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 192 && b === 0)
      || (a === 198 && (b === 18 || b === 19));
  }
  if (!h.includes(':')) return false;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(h);
  if (mapped) return isPrivateAddress(mapped[1]);
  if (h === '::' || h === '::1') return true;
  return /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || /^ff/.test(h);
}
