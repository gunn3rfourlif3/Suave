import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { bootE2eApp, E2eApp } from './support/e2e-app';
import { addDays } from '../src/modules/rates/quote.engine';
import { todayIn } from '../src/modules/rates/rates.service';

/**
 * The direct booking site over HTTP as suave_app, with no session for the
 * guest: the site is found by its key, availability is quoted, a booking is a
 * short hold with a deposit link, pressing Book twice makes one booking, a
 * moved price is not sold silently, the last room cannot be sold twice, and
 * paying confirms the hold. A property's own domain gets a certificate, its
 * brand and its site; nobody else can claim it, and another vendor can read
 * none of the settings.
 */
const run = process.env.DB_AVAILABLE === '1' ? describe : describe.skip;

run('direct booking site (database)', () => {
  let e: E2eApp;
  let owner: DataSource;
  const suffix = Math.random().toString(36).slice(2, 10);
  const vendors: string[] = [];
  const slugs = [`book-a-${suffix}`, `book-b-${suffix}`];
  const emails = { ownerA: `owner-a-${suffix}@book.test`, ownerB: `owner-b-${suffix}@book.test` };
  const guestEmail = `guest-${suffix}@example.com`;
  const domain = `kloof${suffix}.co.za`;
  const tok: Record<string, string> = {};
  let propertyId: string;
  let propertyB: string;
  let roomTypeId: string;
  let ratePlanId: string;
  let totalCents: number;
  const today = todayIn('Africa/Johannesburg');
  const d = (n: number) => addDays(today, n);
  const stay = { checkIn: d(20), checkOut: d(22), adults: 2, children: 0 };
  const key = () => crypto.randomUUID();
  const guest = { guestName: 'Thandi Nkosi', guestEmail, guestPhone: '082 555 0100', acceptTerms: true };
  const qs = (o: Record<string, unknown>) => new URLSearchParams(Object.entries(o).map(([k, v]) => [k, String(v)])).toString();

  beforeAll(async () => {
    process.env.PAYMENT_PROVIDER = 'dev';
    owner = new DataSource({ type: 'postgres', url: process.env.DATABASE_URL });
    await owner.initialize();
    for (const [i, name] of ['A', 'B'].entries()) {
      const [{ id }] = await owner.query(`INSERT INTO vendors (name, slug) VALUES ($1, $2) RETURNING id`, [`Book ${name} ${suffix}`, slugs[i]]);
      vendors.push(id);
    }
    const member = async (vendorId: string, email: string) => {
      const [{ id }] = await owner.query(`INSERT INTO users (name, email) VALUES ('Booking Test', $1) RETURNING id`, [email]);
      await owner.query(`INSERT INTO memberships (vendor_id, user_id, role) VALUES ($1, $2, 'vendor_owner')`, [vendorId, id]);
    };
    await member(vendors[0], emails.ownerA);
    await member(vendors[1], emails.ownerB);
    e = await bootE2eApp();
    for (const [k, v] of Object.entries(emails)) tok[k] = await e.signIn(v);

    propertyId = (await e.call('POST', '/properties', { name: 'Booking Test House' }, tok.ownerA)).body.id;
    expect((await e.call('PATCH', `/properties/${propertyId}`, { depositBps: 5000 }, tok.ownerA)).status).toBe(200);
    roomTypeId = (await e.call('POST', '/room-types', {
      propertyId, name: 'Garden Suite', maxOccupancy: 2, bedConfiguration: [{ type: 'king', count: 1 }], amenities: ['Fireplace'],
    }, tok.ownerA)).body.id;
    for (const name of ['Protea', 'Fynbos']) expect((await e.call('POST', '/rooms', { roomTypeId, name }, tok.ownerA)).status).toBe(201);
    ratePlanId = (await e.call('POST', '/rate-plans', { propertyId, name: 'Bed and breakfast', mealPlan: 'bed_and_breakfast' }, tok.ownerA)).body.id;
    expect((await e.call('PUT', '/rate-prices', { ratePlanId, roomTypeId, nightlyCents: 300_000 }, tok.ownerA)).status).toBe(200);
    propertyB = (await e.call('POST', '/properties', { name: 'Other House' }, tok.ownerB)).body.id;
  }, 90_000);

  afterAll(async () => {
    await e?.close();
    if (owner?.isInitialized) {
      await owner.transaction(async (m) => {
        await m.query(`SET LOCAL session_replication_role = replica`);
        for (const t of ['payment_events', 'payments', 'ledger_entries', 'folio_postings', 'folios', 'accounts', 'reservation_events',
          'messages', 'conversations', 'message_templates', 'reservations', 'guest_consents', 'guests', 'booking_sites', 'rate_prices',
          'rate_plans', 'rooms', 'room_types', 'properties', 'memberships']) {
          await m.query(`DELETE FROM ${t} WHERE vendor_id = ANY($1)`, [vendors]);
        }
      });
      const l = Object.values(emails);
      await owner.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [l]);
      await owner.query(`DELETE FROM users WHERE email = ANY($1)`, [l]);
      await owner.query(`DELETE FROM vendors WHERE id = ANY($1)`, [vendors]);
      await owner.destroy();
    }
  });

  it('a site starts switched off, and a switched-off site is not there', async () => {
    const s = await e.call('GET', `/properties/${propertyId}/booking-site`, undefined, tok.ownerA);
    expect(s.status).toBe(200);
    expect(s.body).toMatchObject({ id: null, enabled: false, slug: 'booking-test-house', payment: 'deposit', holdMinutes: 30 });
    expect((await e.call('GET', `/public/booking/site?site=${slugs[0]}`)).status).toBe(404);
  });

  it('the owner puts it online; another vendor can neither read nor change it', async () => {
    const res = await e.call('PUT', `/properties/${propertyId}/booking-site`, {
      enabled: true, headline: 'A quiet house', brandColor: '#8C5A3C', terms: 'No smoking indoors.',
    }, tok.ownerA);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ enabled: true, brandColor: '#8c5a3c', warnings: [] });
    expect(res.body.addresses[0]).toBe(`https://book.${slugs[0]}.suave.test/`);
    expect((await e.call('GET', `/properties/${propertyId}/booking-site`, undefined, tok.ownerB)).status).toBe(404);
    expect((await e.call('PUT', `/properties/${propertyId}/booking-site`, { enabled: false }, tok.ownerB)).status).toBe(404);
    expect((await e.call('PUT', `/properties/${propertyId}/booking-site`, { brandColor: 'red' }, tok.ownerA)).status).toBe(400);
  });

  it('a guest with no session sees the property, its rooms and its rates, and nothing of anyone else', async () => {
    const res = await e.call('GET', `/public/booking/site?site=${slugs[0]}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ matchedBy: 'vendor', headline: 'A quiet house', payment: 'deposit', depositPercent: 50 });
    expect(res.body.property.name).toBe('Booking Test House');
    expect(res.body.roomTypes.map((t: any) => t.name)).toEqual(['Garden Suite']);
    expect(JSON.stringify(res.body)).not.toMatch(/Protea|Fynbos|vendor_id|vendorId/);
    expect((await e.call('GET', `/public/booking/site?site=${slugs[1]}`)).status).toBe(404);
  });

  it('availability is quoted per room type without naming rooms', async () => {
    const res = await e.call('GET', `/public/booking/availability?${qs({ site: slugs[0], ...stay })}`);
    expect(res.status).toBe(200);
    expect(res.body.nights).toBe(2);
    const [offer] = res.body.offers;
    expect(offer).toMatchObject({ id: roomTypeId, roomsLeft: 2, reason: null });
    expect(offer.rates).toHaveLength(1);
    totalCents = offer.rates[0].totalCents;
    expect(totalCents).toBe(600_000);
    const past = await e.call('GET', `/public/booking/availability?${qs({ site: slugs[0], ...stay, checkIn: d(-1) })}`);
    expect(past.body.problems).toContain('Arrival is in the past.');
  });

  let first: any;

  it('booking makes a short hold with a deposit link, and pressing Book twice makes one booking', async () => {
    const requestKey = key();
    const body = { site: slugs[0], ...stay, ...guest, requestKey, roomTypeId, ratePlanId, expectedTotalCents: totalCents };
    const res = await e.call('POST', '/public/booking/reservations', body);
    expect(res.status).toBe(201);
    first = res.body;
    expect(first).toMatchObject({ status: 'hold', totalCents, payment: { purpose: 'deposit', amountCents: 300_000, status: 'pending' } });
    expect(first.payment.payToken).toMatch(/^[A-Za-z0-9_-]{32,}$/);
    const minutes = (new Date(first.holdExpiresAt).getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(25);
    expect(minutes).toBeLessThanOrEqual(30.5);

    const again = await e.call('POST', '/public/booking/reservations', body);
    expect(again.status).toBe(201);
    expect(again.body.reference).toBe(first.reference);
    const [{ n }] = await owner.query(`SELECT count(*)::int AS n FROM reservations WHERE vendor_id = $1`, [vendors[0]]);
    expect(n).toBe(1);
  });

  it('a price that moved since the search is not sold silently', async () => {
    const res = await e.call('POST', '/public/booking/reservations', {
      site: slugs[0], ...stay, ...guest, requestKey: key(), roomTypeId, ratePlanId, expectedTotalCents: totalCents - 100,
    });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'price_changed', totalCents });
  });

  it('the last room goes once; then the type is fully booked', async () => {
    const book = () => e.call('POST', '/public/booking/reservations', {
      site: slugs[0], ...stay, ...guest, requestKey: key(), roomTypeId, ratePlanId, expectedTotalCents: totalCents,
    });
    expect((await book()).status).toBe(201);
    const third = await book();
    expect(third.status).toBe(409);
    const res = await e.call('GET', `/public/booking/availability?${qs({ site: slugs[0], ...stay })}`);
    expect(res.body.offers[0]).toMatchObject({ roomsLeft: 0, rates: [], reason: 'Fully booked for these nights.' });
  });

  it('the terms must be accepted', async () => {
    const res = await e.call('POST', '/public/booking/reservations', {
      site: slugs[0], ...stay, ...guest, acceptTerms: false, requestKey: key(), roomTypeId, ratePlanId, expectedTotalCents: totalCents,
    });
    expect(res.status).toBe(400);
  });

  it('paying the deposit confirms the booking and puts the money on the folio', async () => {
    const paid = await e.call('POST', `/pay/${first.payment.payToken}/dev`, { approve: true });
    expect(paid.status).toBe(200);
    expect(paid.body.status).toBe('paid');
    const list = await e.call('GET', `/reservations?${qs({ propertyId, from: stay.checkIn, to: stay.checkOut })}`, undefined, tok.ownerA);
    const r = list.body.find((x: any) => x.reference === first.reference);
    expect(r).toMatchObject({ status: 'confirmed', source: 'website', holdExpiresAt: null });
    const full = await e.call('GET', `/reservations/${r.id}`, undefined, tok.ownerA);
    expect(full.body.events.map((ev: any) => ev.toStatus)).toEqual(['hold', 'confirmed']);
    const folio = await e.call('GET', `/reservations/${r.id}/folio`, undefined, tok.ownerA);
    expect(folio.body.reconciled).toBe(true);
  });

  it("a property's own domain gets its certificate, its brand and its site, and nobody else can claim it", async () => {
    const set = await e.call('PUT', `/properties/${propertyId}/booking-site`, { domain: `https://www.${domain.toUpperCase()}/` }, tok.ownerA);
    expect(set.status).toBe(200);
    expect(set.body.domain).toBe(domain);
    expect(set.body.dns).toMatchObject({ host: domain });
    expect((await e.call('GET', `/public/tls-check?domain=www.${domain}`)).status).toBe(200);
    const brand = await e.call('GET', `/branding/${domain}`);
    expect(brand.status).toBe(200);
    expect(brand.body.name).toBe('Booking Test House');
    expect(brand.body.colors.brand).toBe('#8c5a3c');
    const site = await e.call('GET', `/public/booking/site?site=${domain}&property=anything`);
    expect(site.body.matchedBy).toBe('domain');
    expect((await e.call('PUT', `/properties/${propertyB}/booking-site`, { domain }, tok.ownerB)).status).toBe(409);
    expect((await e.call('PUT', `/properties/${propertyB}/booking-site`, { domain: `${slugs[1]}.suave.test` }, tok.ownerB)).status).toBe(400);
  });

  it('switching the site off takes the domain and the site down with it', async () => {
    expect((await e.call('PUT', `/properties/${propertyId}/booking-site`, { enabled: false }, tok.ownerA)).status).toBe(200);
    expect((await e.call('GET', `/public/booking/site?site=${domain}`)).status).toBe(404);
    expect((await e.call('GET', `/public/tls-check?domain=${domain}`)).status).toBe(404);
  });
});
