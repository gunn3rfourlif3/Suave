import { demoHistory } from '../scripts/demo-history';

const rooms = [
  { name: 'Protea', code: 'GR', maxAdults: 2, maxChildren: 0 },
  { name: 'Fynbos', code: 'GR', maxAdults: 2, maxChildren: 0 },
  { name: "Lion's Head", code: 'MS', maxAdults: 2, maxChildren: 1 },
  { name: 'The Loft', code: 'LF', maxAdults: 4, maxChildren: 2 },
];
const nightly = (code: string) => ({ GR: 3200, MS: 4800, LF: 6500 } as Record<string, number>)[code];
const today = '2026-11-30';
const stays = demoHistory({ today, rooms, nightly });

describe('demo history', () => {
  it('is the same every time for the same day (the seed stays idempotent)', () => {
    expect(demoHistory({ today, rooms, nightly })).toEqual(stays);
    expect(new Set(stays.map((s) => s.ref)).size).toBe(stays.length);
  });

  it('gives Reports enough to show: months of stays, every channel, some cancellations', () => {
    expect(stays.length).toBeGreaterThan(60);
    expect(new Set(stays.map((s) => s.source))).toEqual(new Set(['website', 'direct', 'email', 'phone', 'airbnb', 'booking_com']));
    expect(stays.some((s) => s.status === 'cancelled')).toBe(true);
    expect(stays.filter((s) => s.status === 'checked_out').length).toBeGreaterThan(30);
    expect(stays.filter((s) => s.status === 'confirmed').length).toBeGreaterThan(5);
  });

  it('never double-books a room among the stays that hold it', () => {
    for (const room of rooms) {
      const held = stays.filter((s) => s.room === room.name && s.status !== 'cancelled').sort((a, b) => a.checkIn.localeCompare(b.checkIn));
      for (let k = 1; k < held.length; k++) expect(held[k].checkIn >= held[k - 1].checkOut).toBe(true);
    }
  });

  it('leaves the demo week clear and puts departed stays in the past, bookings in the future', () => {
    for (const s of stays) {
      const clear = s.checkOut <= '2026-11-26' || s.checkIn >= '2026-12-10';
      expect(clear).toBe(true);
      if (s.status === 'checked_out' || s.status === 'no_show') expect(s.checkOut <= today).toBe(true);
      if (s.status === 'confirmed') expect(s.checkOut > today).toBe(true);
    }
  });

  it('prices direct stays from the rate and leaves channel imports unpriced, within room limits', () => {
    for (const s of stays) {
      if (s.source === 'airbnb' || s.source === 'booking_com') expect(s.totalCents).toBe(0);
      else expect(s.totalCents).toBe(nightly(rooms.find((r) => r.name === s.room)!.code) * s.nights * 100);
      const room = rooms.find((r) => r.name === s.room)!;
      expect(s.adults).toBeGreaterThanOrEqual(1);
      expect(s.adults).toBeLessThanOrEqual(room.maxAdults);
      expect(s.children).toBeLessThanOrEqual(room.maxChildren);
      expect(s.guest.email).toMatch(/^[a-z.]+@guest\.test$/);
    }
  });
});
