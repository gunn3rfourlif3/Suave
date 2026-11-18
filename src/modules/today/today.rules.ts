import { OCCASION_LABELS, OccasionKind, occasionWithin } from '../guests/guest.rules';

/**
 * The Today screen's arithmetic, pure so test/today-rules.spec.ts can pin it:
 * the four tiles, what needs a person's attention, and the guest moments worth
 * a card.
 */

export interface TodayStay {
  id: string; reference: string; status: string; checkIn: string; checkOut: string; guestName: string;
  guestId: string | null; roomName: string; adults: number; children: number; holdExpiresAt: string | null;
  vip: boolean;
}

export interface TodayOccasion { guestId: string; kind: OccasionKind; month: number; day: number; year: number | null; note: string | null }

export interface NeedsYouItem {
  kind: 'overdue_arrival' | 'overdue_departure' | 'hold_expiring' | 'enquiry' | 'arrival_pending';
  reservationId: string; reference: string; guestName: string; text: string;
}

export interface GuestMoment {
  guestId: string; guestName: string; reservationId: string; roomName: string; date: string;
  kind: OccasionKind | 'vip'; title: string; detail: string;
}

export interface TodayTiles {
  arrivals: { total: number; checkedIn: number };
  departures: { total: number; checkedOut: number };
  inHouse: { rooms: number; sellable: number; occupancyPct: number; guests: number };
  needsYou: number;
}

const HOLD_WARN_MS = 24 * 3_600_000;
const MOMENT_DAYS = 7;
const DAY = 86_400_000;
const addDays = (s: string, n: number) => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d) + n * DAY).toISOString().slice(0, 10);
};
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const short = (s: string) => `${Number(s.slice(8, 10))} ${MONTHS[Number(s.slice(5, 7)) - 1]}`;

/** A stay holds a room tonight when tonight is one of its nights: check-in ≤ today < check-out. */
const tonight = (s: TodayStay, today: string) => s.checkIn <= today && today < s.checkOut;

export function tiles(stays: TodayStay[], sellableRooms: number, today: string, needsYou: number): TodayTiles {
  const arriving = stays.filter((s) => s.checkIn === today && ['hold', 'confirmed', 'checked_in', 'checked_out'].includes(s.status));
  const leaving = stays.filter((s) => s.checkOut === today && ['confirmed', 'checked_in', 'checked_out'].includes(s.status));
  const occupied = stays.filter((s) => tonight(s, today) && ['hold', 'confirmed', 'checked_in'].includes(s.status));
  const inHouse = stays.filter((s) => s.status === 'checked_in');
  return {
    arrivals: { total: arriving.length, checkedIn: arriving.filter((s) => s.status === 'checked_in' || s.status === 'checked_out').length },
    departures: { total: leaving.length, checkedOut: leaving.filter((s) => s.status === 'checked_out').length },
    inHouse: {
      rooms: occupied.length,
      sellable: sellableRooms,
      occupancyPct: sellableRooms ? Math.round((occupied.length / sellableRooms) * 100) : 0,
      guests: inHouse.reduce((n, s) => n + s.adults + s.children, 0),
    },
    needsYou,
  };
}

/**
 * What a person should act on, most urgent first. A booking whose arrival
 * has passed without a check-in is either late or a no-show; a guest still
 * in house after their departure date has not been checked out; a hold about
 * to lapse will free the room unless someone confirms it.
 */
export function needsYou(stays: TodayStay[], today: string, now: Date): NeedsYouItem[] {
  const out: (NeedsYouItem & { rank: number; sort: string })[] = [];
  for (const s of stays) {
    const base = { reservationId: s.id, reference: s.reference, guestName: s.guestName };
    if (s.status === 'confirmed' && s.checkIn < today) {
      out.push({ ...base, kind: 'overdue_arrival', rank: 0, sort: s.checkIn, text: `Was due ${short(s.checkIn)} and has not checked in. Check in or mark a no-show.` });
    } else if (s.status === 'checked_in' && s.checkOut < today) {
      out.push({ ...base, kind: 'overdue_departure', rank: 1, sort: s.checkOut, text: `Was due to leave ${short(s.checkOut)}. Check out or extend the stay.` });
    } else if (s.status === 'hold' && s.holdExpiresAt && new Date(s.holdExpiresAt).getTime() - now.getTime() <= HOLD_WARN_MS) {
      out.push({ ...base, kind: 'hold_expiring', rank: 2, sort: s.holdExpiresAt, text: `Provisional hold on ${s.roomName} lapses soon. Confirm it or let it go.` });
    } else if (s.status === 'hold' && s.checkIn === today) {
      out.push({ ...base, kind: 'hold_expiring', rank: 2, sort: s.checkIn, text: `Arrives today on a provisional hold. Confirm before they arrive.` });
    } else if (s.status === 'enquiry' && s.checkIn >= today) {
      out.push({ ...base, kind: 'enquiry', rank: 3, sort: s.checkIn, text: `Enquiry for ${short(s.checkIn)}–${short(s.checkOut)} waiting on a reply.` });
    }
  }
  return out
    .sort((a, b) => a.rank - b.rank || a.sort.localeCompare(b.sort) || a.reference.localeCompare(b.reference))
    .map((x): NeedsYouItem => ({ kind: x.kind, reservationId: x.reservationId, reference: x.reference, guestName: x.guestName, text: x.text }));
}

/**
 * Guests worth a personal touch in the coming week: an occasion that falls
 * during their stay (or on arrival day if it falls just before), and VIPs
 * arriving. Occasions come first, soonest first; one card per guest.
 */
export function guestMoments(stays: TodayStay[], occasions: TodayOccasion[], today: string): GuestMoment[] {
  const horizon = addDays(today, MOMENT_DAYS);
  const relevant = stays
    .filter((s) => s.guestId && ['confirmed', 'checked_in', 'hold'].includes(s.status))
    .filter((s) => s.checkOut > today && s.checkIn <= horizon)
    .sort((a, b) => a.checkIn.localeCompare(b.checkIn));
  const byGuest = new Map<string, TodayOccasion[]>();
  for (const o of occasions) byGuest.set(o.guestId, [...(byGuest.get(o.guestId) ?? []), o]);

  const found: (GuestMoment & { rank: number })[] = [];
  const seen = new Set<string>();
  for (const s of relevant) {
    if (seen.has(s.guestId!)) continue;
    const from = s.checkIn > today ? s.checkIn : today;
    // A night's stay covers the departure morning too: a birthday breakfast counts.
    const to = s.checkOut < horizon ? s.checkOut : horizon;
    let best: (GuestMoment & { rank: number }) | null = null;
    for (const o of byGuest.get(s.guestId!) ?? []) {
      const date = occasionWithin(o.month, o.day, from, to);
      if (!date || (best && best.date <= date)) continue;
      const years = o.year && o.kind !== 'honeymoon' ? Number(date.slice(0, 4)) - o.year : null;
      const what = OCCASION_LABELS[o.kind];
      best = {
        rank: 0, guestId: s.guestId!, guestName: s.guestName, reservationId: s.id, roomName: s.roomName, date, kind: o.kind,
        title: years && years > 0 ? `${what}, ${ordinal(years)}` : what,
        detail: [date === today ? 'Today' : short(date), s.status === 'checked_in' ? `in ${s.roomName}` : `arrives ${short(s.checkIn)}, ${s.roomName}`, o.note]
          .filter(Boolean).join(' · '),
      };
    }
    if (!best && s.vip && s.checkIn >= today) {
      best = {
        rank: 1, guestId: s.guestId!, guestName: s.guestName, reservationId: s.id, roomName: s.roomName, date: s.checkIn,
        kind: 'vip', title: 'VIP arriving', detail: `${s.checkIn === today ? 'Today' : short(s.checkIn)} · ${s.roomName}`,
      };
    }
    if (best) {
      seen.add(s.guestId!);
      found.push(best);
    }
  }
  return found.sort((a, b) => a.rank - b.rank || a.date.localeCompare(b.date)).map((m) => {
    const out: GuestMoment & { rank?: number } = { ...m };
    delete out.rank;
    return out;
  });
}

export function ordinal(n: number): string {
  const s = n % 100;
  if (s >= 11 && s <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
}
