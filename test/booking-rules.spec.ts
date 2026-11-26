import {
  MAX_PARTY, MAX_SITE_NIGHTS, normaliseColour, offerFor, paymentAsk, pickSite, PublicRoomType, ROOMS_LEFT_SHOWN, SITE_PAYMENTS,
  SiteRow, searchProblems, settingsWarnings, slugFrom, slugProblem, sortOffers,
} from '../src/modules/booking/booking.rules';
import { addDays, Quote } from '../src/modules/rates/quote.engine';

const row = (o: Partial<SiteRow>): SiteRow => ({ vendorId: 'v', propertyId: 'p1', slug: 'kloof-house', name: 'Kloof House', matchedBy: 'vendor', ...o });
const today = '2026-11-26';
const search = (o: Partial<Parameters<typeof searchProblems>[0]> = {}) =>
  searchProblems({ checkIn: addDays(today, 7), checkOut: addDays(today, 9), adults: 2, children: 0, today, minLeadDays: 0, maxAdvanceDays: 540, ...o });
const type: PublicRoomType = { id: 't1', name: 'Garden Suite', description: null, maxOccupancy: 2, beds: [{ type: 'king', count: 1 }], amenities: [], sizeSqm: 40 };
const q = (o: Partial<Quote>): Quote => ({
  ratePlanId: 'bb', ratePlan: 'Bed and breakfast', available: true, problems: [], checkIn: '2026-12-03', checkOut: '2026-12-05',
  nights: [{ date: '2026-12-03', season: null, cents: 250_000 }, { date: '2026-12-04', season: null, cents: 250_000 }],
  minStay: 1, accommodationCents: 500_000, vatCents: 65_217, levyCents: 4_348, totalCents: 504_348, cancellation: [], noShowChargeCents: 0, ...o,
});
const plans = new Map([['bb', { mealPlan: 'bed_and_breakfast', policy: 'Flexible' }], ['nr', { mealPlan: 'room_only', policy: 'Non-refundable' }]]);

describe('booking site rules', () => {
  describe('which site a host opens', () => {
    it('nothing online is nothing', () => {
      expect(pickSite([], 'x')).toEqual({ kind: 'none' });
    });
    it("a property's own domain wins whatever the path names", () => {
      const own = row({ propertyId: 'p2', slug: 'the-cottage', matchedBy: 'domain' });
      expect(pickSite([own], 'kloof-house')).toEqual({ kind: 'site', site: own });
    });
    it("a vendor's only site opens without being named", () => {
      expect(pickSite([row({})])).toEqual({ kind: 'site', site: row({}) });
    });
    it('with several, the guest chooses, or the one named opens', () => {
      const rows = [row({}), row({ propertyId: 'p2', slug: 'the-cottage', name: 'The Cottage' })];
      expect(pickSite(rows)).toEqual({ kind: 'choose', choices: [{ slug: 'kloof-house', name: 'Kloof House' }, { slug: 'the-cottage', name: 'The Cottage' }] });
      expect(pickSite(rows, 'The-Cottage ')).toMatchObject({ kind: 'site', site: { propertyId: 'p2' } });
    });
    it('a name that is not one of them opens nothing rather than guessing', () => {
      expect(pickSite([row({})], 'elsewhere')).toEqual({ kind: 'none' });
    });
  });

  describe('may this search be asked', () => {
    it('an ordinary stay is fine', () => {
      expect(search()).toEqual([]);
    });
    it('dates must be real and in order', () => {
      expect(search({ checkIn: '2026-02-30' })).toEqual(['Choose real arrival and departure dates.']);
      expect(search({ checkOut: addDays(today, 7) })).toContain('Departure must be after arrival.');
    });
    it('arrival in the past is refused; tonight is allowed unless notice is needed', () => {
      expect(search({ checkIn: addDays(today, -1), checkOut: addDays(today, 1) })).toContain('Arrival is in the past.');
      expect(search({ checkIn: today, checkOut: addDays(today, 1) })).toEqual([]);
      expect(search({ checkIn: today, checkOut: addDays(today, 1), minLeadDays: 1 })[0]).toMatch(/from tomorrow/);
      expect(search({ checkIn: addDays(today, 1), checkOut: addDays(today, 2), minLeadDays: 3 })[0]).toMatch(/3 days’ notice/);
    });
    it('long stays, far-off stays and large parties go to the desk', () => {
      expect(search({ checkOut: addDays(today, 7 + MAX_SITE_NIGHTS) })).toEqual([]);
      expect(search({ checkOut: addDays(today, 8 + MAX_SITE_NIGHTS) })[0]).toMatch(/get in touch/);
      expect(search({ checkIn: addDays(today, 541), checkOut: addDays(today, 543) })[0]).toMatch(/that far ahead/);
      expect(search({ adults: MAX_PARTY, children: 1 })[0]).toMatch(/more than 12 guests/);
      expect(search({ adults: 0 })).toContain('At least one adult stays.');
    });
  });

  describe('what the guest is shown', () => {
    it('sellable rates, cheapest first, with a per-night figure rounded down to the rand', () => {
      const o = offerFor(type, 5, [q({}), q({ ratePlanId: 'nr', ratePlan: 'Non-refundable', totalCents: 450_000, accommodationCents: 446_150 })], plans);
      expect(o.rates.map((r) => r.ratePlanId)).toEqual(['nr', 'bb']);
      expect(o.rates[1]).toMatchObject({ mealPlan: 'bed_and_breakfast', policy: 'Flexible', nights: 2, perNightCents: 250_000 });
      expect(o.rates[0].perNightCents).toBe(223_000);
      expect(o.reason).toBeNull();
      // Never a stock count: three or more reads as three.
      expect(o.roomsLeft).toBe(ROOMS_LEFT_SHOWN);
    });
    it('a sold-out type says so and offers nothing, however good its quotes', () => {
      const o = offerFor(type, 0, [q({})], plans);
      expect(o.rates).toEqual([]);
      expect(o.reason).toBe('Fully booked for these nights.');
    });
    it("a free type nobody can sell gives the quote engine's first reason", () => {
      const o = offerFor(type, 1, [q({ available: false, problems: ['Minimum stay is 3 nights.'] }), q({ ratePlanId: 'nr', available: false, problems: [] })], plans);
      expect(o.rates).toEqual([]);
      expect(o.reason).toBe('Minimum stay is 3 nights.');
      expect(offerFor(type, 1, [], plans).reason).toMatch(/Not available online/);
    });
    it('a quote with no price is never shown as free', () => {
      expect(offerFor(type, 2, [q({ totalCents: 0, accommodationCents: 0 })], plans).rates).toEqual([]);
    });
    it('offers that can be booked come first, the rest keep the house order', () => {
      const a = offerFor({ ...type, id: 'a' }, 0, [], plans);
      const b = offerFor({ ...type, id: 'b' }, 1, [q({ totalCents: 900_000 })], plans);
      const c = offerFor({ ...type, id: 'c' }, 1, [q({ totalCents: 300_000 })], plans);
      const d = offerFor({ ...type, id: 'd' }, 0, [], plans);
      expect(sortOffers([a, b, c, d]).map((o) => o.id)).toEqual(['c', 'b', 'a', 'd']);
    });
  });

  describe('what the guest pays', () => {
    it('a deposit is the property share of the stay', () => {
      expect(paymentAsk('deposit', 5000, 504_349)).toEqual({ purpose: 'deposit', amountCents: 252_175 });
    });
    it('no deposit share falls back to holding the stay on the card', () => {
      expect(paymentAsk('deposit', 0, 504_349)).toEqual({ purpose: 'guarantee', amountCents: 504_349 });
    });
    it('paid in full is a deposit of the whole stay; a guarantee holds the whole stay', () => {
      expect(paymentAsk('full', 5000, 504_349)).toEqual({ purpose: 'deposit', amountCents: 504_349 });
      expect(paymentAsk('guarantee', 5000, 504_349)).toEqual({ purpose: 'guarantee', amountCents: 504_349 });
    });
    it('every way of paying asks for something on a priced stay', () => {
      for (const p of SITE_PAYMENTS) for (const bps of [0, 1, 5000, 10_000]) {
        expect(paymentAsk(p, bps, 100).amountCents).toBeGreaterThan(0);
      }
    });
  });

  describe('settings', () => {
    it('slugs are made from names and checked', () => {
      expect(slugFrom('Kloof House – Franschhoek')).toBe('kloof-house-franschhoek');
      expect(slugFrom('Café & Vines')).toBe('cafe-and-vines');
      expect(slugFrom('x'.repeat(80))).toHaveLength(60);
      expect(slugProblem('kloof-house')).toBeNull();
      expect(slugProblem('-kloof')).not.toBeNull();
      expect(slugProblem('')).not.toBeNull();
    });
    it('a brand colour is six hex digits, stored lowercase', () => {
      expect(normaliseColour('#1F2A24')).toEqual({ ok: true, colour: '#1f2a24' });
      expect(normaliseColour('8c5a3c')).toEqual({ ok: true, colour: '#8c5a3c' });
      expect(normaliseColour('')).toEqual({ ok: true, colour: null });
      expect(normaliseColour('red').ok).toBe(false);
    });
    it('warns when the settings will not do what they read like', () => {
      expect(settingsWarnings({ enabled: true, payment: 'deposit', depositBps: 0, activePlans: 1, pricedTypes: 1 })[0]).toMatch(/card guarantee/);
      expect(settingsWarnings({ enabled: true, payment: 'full', depositBps: 0, activePlans: 0, pricedTypes: 0 })[0]).toMatch(/No rate plan/);
      expect(settingsWarnings({ enabled: true, payment: 'full', depositBps: 0, activePlans: 1, pricedTypes: 0 })[0]).toMatch(/No room type has a price/);
      expect(settingsWarnings({ enabled: false, payment: 'guarantee', depositBps: 0, activePlans: 0, pricedTypes: 0 })).toEqual([]);
    });
  });
});
