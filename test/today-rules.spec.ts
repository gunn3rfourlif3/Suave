import { guestMoments, needsYou, ordinal, tiles, TodayStay } from '../src/modules/today/today.rules';

const today = '2026-11-18';
const now = new Date('2026-11-18T08:00:00Z');
let n = 0;
const stay = (o: Partial<TodayStay>): TodayStay => ({
  id: `r${++n}`, reference: `KH-${n}`, status: 'confirmed', checkIn: today, checkOut: '2026-11-20', guestName: `Guest ${n}`,
  guestId: `g${n}`, roomName: `Room ${n}`, adults: 2, children: 0, holdExpiresAt: null, vip: false, ...o,
});

describe('today rules', () => {
  it('counts arrivals, departures and tonight\'s occupancy from the same rows', () => {
    const rows = [
      stay({ status: 'checked_in', checkIn: '2026-11-17', checkOut: '2026-11-19', children: 1 }),
      stay({ status: 'confirmed' }),
      stay({ status: 'checked_in' }),
      stay({ status: 'hold', checkIn: today, holdExpiresAt: '2026-11-25T00:00:00Z' }),
      stay({ status: 'checked_out', checkIn: '2026-11-15', checkOut: today }),
      stay({ status: 'checked_in', checkIn: '2026-11-16', checkOut: today }),
      stay({ status: 'enquiry', checkIn: today }),
    ];
    const t = tiles(rows, 7, today, 2);
    expect(t.arrivals).toEqual({ total: 3, checkedIn: 1 });
    expect(t.departures).toEqual({ total: 2, checkedOut: 1 });
    // Tonight: the in-house 17–19 stay, today's confirmed, today's checked-in and the hold. Departing guests are not.
    expect(t.inHouse).toEqual({ rooms: 4, sellable: 7, occupancyPct: 57, guests: 3 + 2 + 2 });
    expect(t.needsYou).toBe(2);
  });

  it('has no occupancy to divide when no room is on sale', () => {
    expect(tiles([], 0, today, 0).inHouse.occupancyPct).toBe(0);
  });

  it('puts overdue arrivals and departures before lapsing holds and enquiries', () => {
    const items = needsYou([
      stay({ reference: 'E', status: 'enquiry', checkIn: '2026-11-25', checkOut: '2026-11-27' }),
      stay({ reference: 'H', status: 'hold', checkIn: '2026-11-22', holdExpiresAt: '2026-11-18T20:00:00Z' }),
      stay({ reference: 'H2', status: 'hold', checkIn: '2026-11-30', holdExpiresAt: '2026-11-21T20:00:00Z' }),
      stay({ reference: 'D', status: 'checked_in', checkIn: '2026-11-14', checkOut: '2026-11-17' }),
      stay({ reference: 'A', status: 'confirmed', checkIn: '2026-11-17', checkOut: '2026-11-19' }),
      stay({ reference: 'OK', status: 'confirmed' }),
      stay({ reference: 'OLD', status: 'enquiry', checkIn: '2026-11-10', checkOut: '2026-11-12' }),
    ], today, now);
    expect(items.map((i) => i.reference)).toEqual(['A', 'D', 'H', 'E']);
    expect(items.map((i) => i.kind)).toEqual(['overdue_arrival', 'overdue_departure', 'hold_expiring', 'enquiry']);
    expect(items[0].text).toMatch(/17 Nov/);
  });

  it('flags a provisional hold arriving today even when the hold runs longer', () => {
    const items = needsYou([stay({ status: 'hold', holdExpiresAt: '2026-11-25T00:00:00Z' })], today, now);
    expect(items).toHaveLength(1);
    expect(items[0].text).toMatch(/Arrives today/);
  });

  it('finds an occasion during a stay, counting the years, and one card per guest', () => {
    const a = stay({ guestId: 'gA', guestName: 'Thandi', status: 'checked_in', checkIn: '2026-11-17', checkOut: '2026-11-20', roomName: 'Protea' });
    const b = stay({ guestId: 'gB', guestName: 'Whitfields', checkIn: '2026-11-19', checkOut: '2026-11-22', roomName: 'Fynbos', vip: true });
    const c = stay({ guestId: 'gC', guestName: 'Botha', checkIn: '2026-11-21', checkOut: '2026-11-24', vip: true, roomName: "Lion's Head" });
    const d = stay({ guestId: 'gD', guestName: 'Far off', checkIn: '2026-12-10', checkOut: '2026-12-12', vip: true });
    const moments = guestMoments([a, b, c, d], [
      { guestId: 'gA', kind: 'birthday', month: 11, day: 19, year: 1988, note: 'Cake' },
      { guestId: 'gA', kind: 'anniversary', month: 11, day: 20, year: 2010, note: null },
      { guestId: 'gB', kind: 'anniversary', month: 11, day: 20, year: 2016, note: null },
      { guestId: 'gC', kind: 'birthday', month: 3, day: 1, year: null, note: null },
    ], today);
    expect(moments.map((m) => [m.guestName, m.kind, m.title, m.date])).toEqual([
      ['Thandi', 'birthday', 'Birthday, 38th', '2026-11-19'],
      ['Whitfields', 'anniversary', 'Anniversary, 10th', '2026-11-20'],
      ['Botha', 'vip', 'VIP arriving', '2026-11-21'],
    ]);
    expect(moments[0].detail).toBe('19 Nov · in Protea · Cake');
  });

  it('ignores cancelled-in-all-but-name stays: enquiries and departed guests get no card', () => {
    const moments = guestMoments([
      stay({ guestId: 'gE', status: 'enquiry', vip: true }),
      stay({ guestId: 'gF', status: 'checked_out', checkIn: '2026-11-15', checkOut: today, vip: true }),
    ], [{ guestId: 'gE', kind: 'birthday', month: 11, day: 18, year: null, note: null }], today);
    expect(moments).toEqual([]);
  });

  it('writes ordinals the English way', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111].map(ordinal)).toEqual(
      ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '101st', '111th'],
    );
  });
});
