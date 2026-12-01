/**
 * Four months of past stays and two of future bookings for the demo
 * property, so Reports (occupancy, ADR, RevPAR, channel mix, booking pace)
 * and a guest's stay history have something to show on the day of a demo.
 *
 * Pure and deterministic: the same seed day gives the same bookings, so
 * re-running the seed adds nothing (references are fixed) and a spec can
 * check the data is sound without a database. The week around the seed day
 * is left to DEMO_STAYS, which tells its own story on the calendar.
 *
 * Every guest here is invented; emails use the reserved .test domain.
 */

export interface HistoryStay {
  ref: string;
  room: string;
  checkIn: string;
  checkOut: string;
  nights: number;
  status: 'checked_out' | 'confirmed' | 'cancelled' | 'no_show';
  source: 'direct' | 'website' | 'email' | 'phone' | 'airbnb' | 'booking_com';
  adults: number;
  children: number;
  guest: { name: string; email: string };
  /** Days before arrival the booking was made (and confirmed). */
  leadDays: number;
  totalCents: number;
}

const FIRST = ['Naledi', 'Johan', 'Amahle', 'Marco', 'Sophie', 'Kagiso', 'Ingrid', 'Tariq', 'Elena', 'Bongani', 'Charlotte', 'Rui',
  'Zanele', 'Henrik', 'Ayesha', 'Daniel', 'Mbali', 'Lukas', 'Priya', 'Themba', 'Grace', 'Oliver', 'Nomsa', 'Femke'];
const LAST = ['Khumalo', 'van der Merwe', 'Pillay', 'Rossi', 'Laurent', 'Molefe', 'Svensson', 'Hassan', 'Costa', 'Zulu', 'Hughes',
  'Ferreira', 'Mahlangu', 'Larsen', 'Patel', 'Cohen', 'Ndaba', 'Becker', 'Reddy', 'Sithole', 'Okafor', 'Bennett', 'Mthembu', 'de Vries'];

/** Small, seedable PRNG (mulberry32): the demo must look random and be repeatable. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export interface HistoryInput {
  today: string;
  rooms: Array<{ name: string; code: string; maxAdults: number; maxChildren: number }>;
  /** Rand incl. VAT for one night in a room type on a date. */
  nightly: (code: string, date: string) => number;
  pastDays?: number;
  futureDays?: number;
  /** DEMO_STAYS' window, in days from today, left free. */
  keepClear?: [number, number];
}

export function demoHistory(i: HistoryInput): HistoryStay[] {
  const past = i.pastDays ?? 120;
  const future = i.futureDays ?? 60;
  const [clearFrom, clearTo] = i.keepClear ?? [-4, 10];
  const out: HistoryStay[] = [];
  let n = 0;
  i.rooms.forEach((room, ri) => {
    const r = rng(0x5ea1 + ri * 7919);
    let offset = -past;
    while (offset < future) {
      // Gaps between stays: busier in the past (summer high season ahead is filling up).
      offset += Math.floor(r() * (offset < 0 ? 4 : 7));
      const nights = 1 + Math.floor(r() * (room.code === 'LF' ? 6 : 4));
      const end = offset + nights;
      if (end > future) break;
      if (end > clearFrom && offset < clearTo) { offset = clearTo; continue; }
      const checkIn = addDays(i.today, offset);
      const checkOut = addDays(i.today, end);
      const roll = r();
      const source: HistoryStay['source'] = roll < 0.3 ? 'website' : roll < 0.45 ? 'direct' : roll < 0.55 ? 'email' : roll < 0.62 ? 'phone' : roll < 0.84 ? 'airbnb' : 'booking_com';
      const fate = r();
      const status: HistoryStay['status'] = end <= 0
        ? (fate < 0.06 ? 'cancelled' : fate < 0.08 ? 'no_show' : 'checked_out')
        : (fate < 0.07 ? 'cancelled' : 'confirmed');
      const adults = Math.max(1, Math.min(room.maxAdults, 1 + Math.floor(r() * room.maxAdults)));
      const children = room.maxChildren ? Math.floor(r() * (room.maxChildren + 1)) : 0;
      const first = FIRST[Math.floor(r() * FIRST.length)];
      const last = LAST[Math.floor(r() * LAST.length)];
      // Channel imports carry no price (iCal has none), as in production.
      let total = 0;
      if (source !== 'airbnb' && source !== 'booking_com') {
        for (let k = 0; k < nights; k++) total += i.nightly(room.code, addDays(checkIn, k));
      }
      n += 1;
      out.push({
        ref: `KH-H${String(n).padStart(3, '0')}`,
        room: room.name, checkIn, checkOut, nights, status, source, adults, children,
        guest: { name: `${first} ${last}`, email: `${first}.${last}`.toLowerCase().replace(/[^a-z.]/g, '') + '@guest.test' },
        leadDays: 2 + Math.floor(r() * 60),
        totalCents: Math.round(total * 100),
      });
      offset = end;
    }
  });
  return out;
}
