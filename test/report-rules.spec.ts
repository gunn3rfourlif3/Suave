import {
  bySource, dates, lastYear, nightly, onBooks, pace, rangeProblem, ReportRoom, ReportStay, roomRevenueByNight, totals,
} from '../src/modules/reports/report.rules';
import { nightCharges } from '../src/modules/ledger/folio.engine';
import { addDays } from '../src/modules/rates/quote.engine';

const from = '2026-12-01';
const to = '2026-12-11'; // ten nights
const d = (n: number) => addDays(from, n);
const rooms: ReportRoom[] = [
  { id: 'r1', roomTypeId: 'suite', deletedOn: null },
  { id: 'r2', roomTypeId: 'suite', deletedOn: null },
  { id: 'r3', roomTypeId: 'garden', deletedOn: null },
  { id: 'r4', roomTypeId: 'garden', deletedOn: d(5) },
];
const stay = (o: Partial<ReportStay>): ReportStay => ({
  id: Math.random().toString(36).slice(2), roomId: 'r1', roomTypeId: 'suite', status: 'confirmed', source: 'direct',
  checkIn: d(0), checkOut: d(2), totalCents: 230_000, quote: null, bookedOn: '2026-10-01', cancelledOn: null, ...o,
});
const run = (stays: ReportStay[], o: Partial<Parameters<typeof nightly>[0]> = {}) =>
  nightly({ from, to, rooms, stays, outOfOrder: [], tourismLevyBps: 0, ...o });

describe('report rules', () => {
  it('counts the nights of [from, to)', () => {
    expect(dates(from, to)).toHaveLength(10);
    expect(rangeProblem(from, to)).toBeNull();
    expect(rangeProblem(to, from)).toMatch(/end after/);
    expect(rangeProblem('2026-02-30', to)).toMatch(/real/);
    expect(rangeProblem('2026-01-01', '2027-01-03')).toMatch(/at most 366/);
  });

  it('room revenue is the price less VAT and levy, night by night as the folio charges it', () => {
    const s = stay({ checkIn: d(0), checkOut: d(3), totalCents: 345_000 });
    const rev = roomRevenueByNight(s, 100);
    const charges = nightCharges({ checkIn: s.checkIn, checkOut: s.checkOut, totalCents: s.totalCents, quote: null, tourismLevyBps: 100 });
    expect([...rev.values()]).toEqual(charges.map((c) => c.amountCents - c.vatCents - c.levyCents));
    const vat = charges.reduce((a, c) => a + c.vatCents, 0);
    const levy = charges.reduce((a, c) => a + c.levyCents, 0);
    expect([...rev.values()].reduce((a, b) => a + b, 0)).toBe(345_000 - vat - levy);
  });

  it('occupancy, ADR and RevPAR', () => {
    // 4 rooms for 5 nights + 3 for 5 = 35 available; 2 + 3 nights sold.
    const rows = run([
      stay({ checkIn: d(0), checkOut: d(2), totalCents: 230_000 }),
      stay({ roomId: 'r3', roomTypeId: 'garden', checkIn: d(4), checkOut: d(7), totalCents: 345_000 }),
    ]);
    const t = totals(rows);
    expect(t.availableNights).toBe(35);
    expect(t.soldNights).toBe(5);
    expect(t.occupancyBps).toBe(Math.round((5 / 35) * 10_000));
    // R2 300 a night incl. VAT is R2 000 ex VAT.
    expect(t.revenueCents).toBe(500_000);
    expect(t.adrCents).toBe(100_000);
    expect(t.revparCents).toBe(Math.round(500_000 / 35));
  });

  it('only confirmed, in-house and departed stays are sold', () => {
    const rows = run(['hold', 'enquiry', 'cancelled', 'no_show', 'confirmed', 'checked_in', 'checked_out'].map((status, i) =>
      stay({ status, roomId: i < 4 ? 'r1' : `r${i - 2}` })));
    expect(totals(rows).soldNights).toBe(6);
  });

  it('clips stays to the window', () => {
    const rows = run([stay({ checkIn: d(-3), checkOut: d(1) }), stay({ roomId: 'r2', checkIn: d(9), checkOut: d(14) })]);
    expect(rows.map((r) => r.sold)).toEqual([1, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
  });

  it('an empty out-of-order room is not available; one with a guest in it still is', () => {
    const outOfOrder = [{ roomId: 'r2', from: d(2), to: d(4) }, { roomId: 'r1', from: d(0), to: null }];
    const rows = run([stay({ checkIn: d(0), checkOut: d(1) })], { outOfOrder });
    expect(rows[0].available).toBe(4); // r1 out but occupied
    expect(rows[1].available).toBe(3); // r1 out and empty
    expect(rows[2].available).toBe(2); // and r2
    expect(rows[4].available).toBe(3);
  });

  it("channel imports count for occupancy but not for ADR", () => {
    const rows = run([stay({ checkIn: d(0), checkOut: d(2), totalCents: 230_000 }), stay({ roomId: 'r2', source: 'airbnb', checkIn: d(0), checkOut: d(2), totalCents: 0 })]);
    const t = totals(rows);
    expect(t.soldNights).toBe(4);
    expect(t.unpricedNights).toBe(2);
    expect(t.adrCents).toBe(100_000);
  });

  it('by room type, and channel mix', () => {
    const stays = [
      stay({ checkIn: d(0), checkOut: d(2) }),
      stay({ roomId: 'r3', roomTypeId: 'garden', source: 'website', checkIn: d(1), checkOut: d(4), totalCents: 345_000 }),
      stay({ roomId: 'r2', source: 'website', checkIn: d(9), checkOut: d(12), totalCents: 345_000 }),
    ];
    expect(totals(run(stays, { roomTypeId: 'garden' })).soldNights).toBe(3);
    const mix = bySource({ from, to, stays, tourismLevyBps: 0, roomIds: new Set(rooms.map((r) => r.id)) });
    expect(mix).toEqual([
      { source: 'website', stays: 2, nights: 4, revenueCents: 300_000 + 100_000 },
      { source: 'direct', stays: 1, nights: 2, revenueCents: 200_000 },
    ]);
  });

  it('over thousands of random stays, nights and revenue add up to the stays', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (let t = 0; t < 300; t++) {
      const stays: ReportStay[] = [];
      for (let k = 0; k < 8; k++) {
        const start = Math.floor(rnd() * 9);
        const n = 1 + Math.floor(rnd() * (10 - start));
        stays.push(stay({ roomId: `r${1 + (k % 3)}`, checkIn: d(start), checkOut: d(start + n), totalCents: Math.floor(rnd() * 5_000_000) }));
      }
      const levy = Math.floor(rnd() * 300);
      const tt = totals(nightly({ from, to, rooms, stays, outOfOrder: [], tourismLevyBps: levy }));
      const expected = stays.reduce((a, s) => a + [...roomRevenueByNight(s, levy).values()].reduce((x, y) => x + y, 0), 0);
      expect(tt.revenueCents).toBe(expected);
      expect(tt.soldNights).toBe(stays.reduce((a, s) => a + (Date.parse(s.checkOut) - Date.parse(s.checkIn)) / 86_400_000, 0));
    }
  });

  describe('booking pace', () => {
    it('on the books from confirmation until cancelled', () => {
      const s = stay({ bookedOn: '2026-10-01', cancelledOn: '2026-11-01', status: 'cancelled' });
      expect(onBooks(s, '2026-09-30')).toBe(false);
      expect(onBooks(s, '2026-10-01')).toBe(true);
      expect(onBooks(s, '2026-10-31')).toBe(true);
      expect(onBooks(s, '2026-11-01')).toBe(false);
      expect(onBooks(stay({ status: 'hold', bookedOn: null }), '2026-12-01')).toBe(false);
      expect(onBooks(stay({ status: 'cancelled', bookedOn: null, cancelledOn: '2026-10-05' }), '2026-10-02')).toBe(false);
    });

    it('builds up to today, never past it', () => {
      const stays = [
        stay({ bookedOn: addDays(from, -30), checkIn: d(0), checkOut: d(2) }),
        stay({ roomId: 'r2', bookedOn: addDays(from, -10), checkIn: d(3), checkOut: d(6), totalCents: 345_000 }),
        stay({ roomId: 'r3', bookedOn: addDays(from, -20), cancelledOn: addDays(from, -5), status: 'cancelled', checkIn: d(1), checkOut: d(2) }),
      ];
      const pts = pace({ from, to, stays, tourismLevyBps: 0, lead: 40, today: addDays(from, -3), roomIds: new Set(['r1', 'r2', 'r3']) });
      expect(pts[0]).toMatchObject({ daysBefore: 40, roomNights: 0 });
      expect(pts[pts.length - 1].daysBefore).toBe(3);
      const at = (n: number) => pts.find((p) => p.daysBefore === n)!;
      expect(at(30).roomNights).toBe(2);
      expect(at(20).roomNights).toBe(3);
      expect(at(10)).toMatchObject({ roomNights: 6, revenueCents: 200_000 + 300_000 + 200_000 });
      expect(at(5).roomNights).toBe(5);
    });

    it('last year is 52 weeks back, so weekdays line up', () => {
      expect(lastYear('2026-12-01')).toBe('2025-12-02');
      expect(new Date(lastYear('2026-12-01')).getUTCDay()).toBe(new Date('2026-12-01').getUTCDay());
    });
  });
});
