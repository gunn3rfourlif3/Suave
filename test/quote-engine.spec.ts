import {
  addDays, cancellationSchedule, formatDate, nightPrice, nightsBetween, parseDate, policyProblems, PriceRow, quote,
  QuoteInput, SeasonRule, vatInside,
} from '../src/modules/rates/quote.engine';
import { todayIn } from '../src/modules/rates/rates.service';

const R = (rand: number) => rand * 100;

const base: PriceRow = { seasonId: null, nightlyCents: R(3000), baseOccupancy: 2, extraAdultCents: R(800), extraChildCents: R(400) };

const season = (over: Partial<SeasonRule>): SeasonRule => ({
  id: 's', name: 'Season', startDate: '2026-12-01', endDate: '2026-12-31', priority: 0, minStay: null,
  closedToArrival: false, closedToDeparture: false, stopSell: false, ...over,
});

const input = (over: Partial<QuoteInput> = {}): QuoteInput => ({
  checkIn: '2026-11-20',
  checkOut: '2026-11-23',
  adults: 2,
  children: 0,
  roomType: { name: 'Mountain Suite', maxOccupancy: 3, maxAdults: 2, maxChildren: 1 },
  plan: { id: 'plan', name: 'Flexible', minStay: 1, maxStay: null, active: true },
  prices: [base],
  seasons: [],
  policy: null,
  tourismLevyBps: 0,
  ...over,
});

describe('quote engine', () => {
  describe('dates', () => {
    it('accepts only real calendar dates', () => {
      expect(parseDate('2026-02-28')).not.toBeNull();
      expect(parseDate('2026-02-29')).toBeNull();
      expect(parseDate('2028-02-29')).not.toBeNull();
      expect(parseDate('2026-13-01')).toBeNull();
      expect(parseDate('26-1-1')).toBeNull();
    });

    it('counts nights across month, year and leap-day boundaries', () => {
      expect(nightsBetween('2026-12-30', '2027-01-02')).toBe(3);
      expect(nightsBetween('2028-02-28', '2028-03-01')).toBe(2);
      expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
      expect(addDays('2026-11-20', -14)).toBe('2026-11-06');
    });

    it('formats dates en-ZA style without depending on ICU', () => {
      expect(formatDate('2026-12-24')).toBe('24 Dec 2026');
    });

    it("knows today in the property's timezone, not the server's", () => {
      // 23:30 UTC on 17 Nov is already 18 Nov in Johannesburg (UTC+2).
      expect(todayIn('Africa/Johannesburg', new Date('2026-11-17T23:30:00Z'))).toBe('2026-11-18');
      expect(todayIn('Not/AZone', new Date('2026-11-17T10:00:00Z'))).toBe('2026-11-17');
    });
  });

  describe('pricing', () => {
    it('charges the base price for the included guests', () => {
      expect(nightPrice(base, 2, 0)).toBe(R(3000));
      expect(nightPrice(base, 1, 1)).toBe(R(3000)); // the child takes the second included place
    });

    it('charges extra adults and children beyond the included places, adults first', () => {
      expect(nightPrice(base, 3, 0)).toBe(R(3800));
      expect(nightPrice(base, 2, 1)).toBe(R(3400));
      expect(nightPrice(base, 3, 2)).toBe(R(3000 + 800 + 800));
    });

    it('quotes a plain stay with VAT carved out of the inclusive total', () => {
      const q = quote(input());
      expect(q.available).toBe(true);
      expect(q.problems).toEqual([]);
      expect(q.nights.map((n) => n.date)).toEqual(['2026-11-20', '2026-11-21', '2026-11-22']);
      expect(q.accommodationCents).toBe(R(9000));
      // R9 000 incl. 15% VAT: R7 826.09 net, R1 173.91 VAT.
      expect(q.vatCents).toBe(117391);
      expect(q.levyCents).toBe(0);
      expect(q.totalCents).toBe(R(9000));
    });

    it('rounds VAT to the cent, and VAT plus net is always the inclusive amount', () => {
      for (const c of [1, 99, 115, 100000, 123457, 999999]) {
        const vat = vatInside(c);
        expect(Number.isInteger(vat)).toBe(true);
        expect(Math.abs(c - vat - c / 1.15)).toBeLessThanOrEqual(0.5);
      }
    });

    it('adds a tourism levy on top, on accommodation excluding VAT', () => {
      const q = quote(input({ tourismLevyBps: 100 }));
      expect(q.levyCents).toBe(Math.round((R(9000) - 117391) / 100)); // 1% of R7 826.09
      expect(q.totalCents).toBe(R(9000) + q.levyCents);
    });

    it('prices each night from the highest-priority season that has a price, else the base', () => {
      const summer = season({ id: 'summer', name: 'Summer', startDate: '2026-11-21', endDate: '2027-02-28', priority: 1 });
      const festive = season({ id: 'festive', name: 'Festive', startDate: '2026-11-22', endDate: '2026-11-22', priority: 5 });
      const unpricedTop = season({ id: 'event', name: 'Event', startDate: '2026-11-20', endDate: '2026-11-30', priority: 9 });
      const q = quote(input({
        seasons: [summer, festive, unpricedTop],
        prices: [
          base,
          { ...base, seasonId: 'summer', nightlyCents: R(4000) },
          { ...base, seasonId: 'festive', nightlyCents: R(6000) },
        ],
      }));
      expect(q.nights).toEqual([
        { date: '2026-11-20', season: null, cents: R(3000) },
        { date: '2026-11-21', season: 'Summer', cents: R(4000) },
        { date: '2026-11-22', season: 'Festive', cents: R(6000) },
      ]);
      expect(q.accommodationCents).toBe(R(13000));
    });

    it('breaks a priority tie in favour of the shorter, more specific season', () => {
      const long = season({ id: 'long', name: 'Long', startDate: '2026-11-01', endDate: '2026-11-30' });
      const short = season({ id: 'short', name: 'Short', startDate: '2026-11-20', endDate: '2026-11-21' });
      const q = quote(input({
        checkOut: '2026-11-21',
        seasons: [long, short],
        prices: [{ ...base, seasonId: 'long', nightlyCents: R(1000) }, { ...base, seasonId: 'short', nightlyCents: R(2000) }],
      }));
      expect(q.nights[0]).toMatchObject({ season: 'Short', cents: R(2000) });
    });

    it('says which nights have no price instead of quoting them at nothing', () => {
      const q = quote(input({ prices: [] }));
      expect(q.available).toBe(false);
      expect(q.problems).toContain('Flexible has no price for Mountain Suite on 3 of these nights.');
      const one = quote(input({ checkOut: '2026-11-21', prices: [] }));
      expect(one.problems).toContain('Flexible has no price for Mountain Suite on 20 Nov 2026.');
    });
  });

  describe('restrictions', () => {
    it('applies the plan minimum and maximum stay', () => {
      expect(quote(input({ plan: { id: 'p', name: 'Weekly', minStay: 7, maxStay: null, active: true } })).problems)
        .toContain('Arrivals on 20 Nov 2026 need at least 7 nights.');
      expect(quote(input({ plan: { id: 'p', name: 'Short', minStay: 1, maxStay: 2, active: true } })).problems)
        .toContain('Short allows at most 2 nights.');
    });

    it('takes minimum stay from the season covering the arrival night, which may relax or tighten the plan', () => {
      const xmas = season({ name: 'Christmas', startDate: '2026-11-20', endDate: '2026-11-20', minStay: 5, priority: 2 });
      const q = quote(input({ seasons: [xmas] }));
      expect(q.minStay).toBe(5);
      expect(q.problems).toContain('Arrivals on 20 Nov 2026 need at least 5 nights (Christmas).');
      // A season starting mid-stay does not change the arrival's minimum.
      const later = season({ name: 'Later', startDate: '2026-11-21', endDate: '2026-11-30', minStay: 7 });
      expect(quote(input({ seasons: [later] })).available).toBe(true);
      // Midweek special relaxes a plan's two-night rule.
      const relax = season({ name: 'Midweek', startDate: '2026-11-20', endDate: '2026-11-20', minStay: 1 });
      expect(quote(input({ checkOut: '2026-11-21', plan: { id: 'p', name: 'F', minStay: 2, maxStay: null, active: true }, seasons: [relax] })).available).toBe(true);
    });

    it('refuses arrivals on a closed-to-arrival date and departures on a closed-to-departure date', () => {
      const cta = season({ name: 'New Year', startDate: '2026-11-20', endDate: '2026-11-20', closedToArrival: true });
      expect(quote(input({ seasons: [cta] })).problems).toContain('No arrivals on 20 Nov 2026 (New Year).');
      const ctd = season({ name: 'Changeover', startDate: '2026-11-23', endDate: '2026-11-23', closedToDeparture: true });
      expect(quote(input({ seasons: [ctd] })).problems).toContain('No departures on 23 Nov 2026 (Changeover).');
      // Closed to arrival on a date the guest only stays through is fine.
      const mid = season({ name: 'Mid', startDate: '2026-11-21', endDate: '2026-11-21', closedToArrival: true, closedToDeparture: true });
      expect(quote(input({ seasons: [mid] })).available).toBe(true);
    });

    it('stops sale for any night inside a stop-sell season', () => {
      const closed = season({ name: 'Refurbishment', startDate: '2026-11-22', endDate: '2026-11-25', stopSell: true });
      expect(quote(input({ seasons: [closed] })).problems).toContain('Not on sale for part of this stay (Refurbishment).');
      // Departure morning is not a night.
      const after = season({ name: 'After', startDate: '2026-11-23', endDate: '2026-11-25', stopSell: true });
      expect(quote(input({ seasons: [after] })).available).toBe(true);
    });

    it('checks occupancy against the room type', () => {
      expect(quote(input({ adults: 3 })).problems).toEqual(expect.arrayContaining(['Mountain Suite takes at most 2 adults.']));
      expect(quote(input({ adults: 2, children: 2 })).problems).toEqual(
        expect.arrayContaining(['Mountain Suite sleeps at most 3.', 'Mountain Suite takes at most 1 child.']),
      );
      expect(quote(input({ adults: 0 })).problems).toContain('At least one adult must stay.');
      const adultsOnly = { name: 'Garden Room', maxOccupancy: 2, maxAdults: 2, maxChildren: 0 };
      expect(quote(input({ roomType: adultsOnly, adults: 1, children: 1 })).problems).toContain('Garden Room is for adults only.');
    });

    it('refuses impossible stays outright', () => {
      expect(quote(input({ checkOut: '2026-11-20' })).problems).toEqual(['Check-out must be after check-in.']);
      expect(quote(input({ checkIn: '2026-02-30' })).problems).toEqual(['Dates must be real calendar dates, written YYYY-MM-DD.']);
      expect(quote(input({ checkOut: '2027-03-01' })).problems).toEqual(['A stay can be at most 90 nights.']);
    });

    it('refuses an arrival in the past and a plan off sale', () => {
      const q = quote(input({ today: '2026-11-21', plan: { id: 'p', name: 'Old', minStay: 1, maxStay: null, active: false } }));
      expect(q.problems).toEqual(expect.arrayContaining(['Arrival is in the past.', 'Old is not on sale.']));
      expect(quote(input({ today: '2026-11-20' })).available).toBe(true);
    });

    it('still returns the figures when a stay cannot be sold, so the desk sees why and what it would cost', () => {
      const q = quote(input({ adults: 3 }));
      expect(q.available).toBe(false);
      expect(q.accommodationCents).toBeGreaterThan(0);
    });
  });

  describe('cancellation', () => {
    const policy = {
      name: 'Flexible', nonRefundable: false, noShowChargePercent: 100,
      tiers: [{ daysBefore: 2, chargePercent: 100 }, { daysBefore: 14, chargePercent: 50 }],
    };

    it('turns tiers into dated steps, free before the first', () => {
      expect(cancellationSchedule(policy, '2026-12-20', R(10000))).toEqual([
        { from: null, chargePercent: 0, chargeCents: 0 },
        { from: '2026-12-06', chargePercent: 50, chargeCents: R(5000) },
        { from: '2026-12-18', chargePercent: 100, chargeCents: R(10000) },
      ]);
    });

    it('charges everything from booking when non-refundable, and nothing when there is no policy', () => {
      expect(cancellationSchedule({ ...policy, nonRefundable: true }, '2026-12-20', 500)).toEqual([
        { from: null, chargePercent: 100, chargeCents: 500 },
      ]);
      expect(cancellationSchedule(null, '2026-12-20', 500)).toEqual([{ from: null, chargePercent: 0, chargeCents: 0 }]);
    });

    it('does not invent a free window when the earliest tier charges nothing', () => {
      const steps = cancellationSchedule({ ...policy, tiers: [{ daysBefore: 30, chargePercent: 0 }, { daysBefore: 7, chargePercent: 100 }] }, '2026-12-20', 100);
      expect(steps.map((s) => s.from)).toEqual(['2026-11-20', '2026-12-13']);
    });

    it('puts the schedule and the no-show charge on the quote, on the total including levy', () => {
      const q = quote(input({ policy: { ...policy, noShowChargePercent: 50 }, tourismLevyBps: 100 }));
      expect(q.cancellation[1]).toMatchObject({ from: '2026-11-06', chargeCents: Math.round(q.totalCents / 2) });
      expect(q.noShowChargeCents).toBe(Math.round(q.totalCents / 2));
    });

    it('validates a policy in sentences', () => {
      expect(policyProblems(policy)).toEqual([]);
      expect(policyProblems({ ...policy, tiers: [{ daysBefore: 14, chargePercent: 100 }, { daysBefore: 2, chargePercent: 50 }] }))
        .toEqual(['Charges must rise, or stay level, as arrival gets closer.']);
      expect(policyProblems({ ...policy, tiers: [{ daysBefore: 7, chargePercent: 10 }, { daysBefore: 7, chargePercent: 20 }] }))
        .toContain('Two steps start 7 days before arrival.');
      expect(policyProblems({ ...policy, noShowChargePercent: 120 })).toContain('The no-show charge must be a whole percentage from 0 to 100.');
      // Tiers are irrelevant when nothing is refunded.
      expect(policyProblems({ nonRefundable: true, noShowChargePercent: 100, tiers: [{ daysBefore: -1, chargePercent: 500 }] })).toEqual([]);
    });
  });
});
