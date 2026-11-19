import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { bootE2eApp, E2eApp } from './support/e2e-app';
import { addDays } from '../src/modules/rates/quote.engine';
import { todayIn } from '../src/modules/rates/rates.service';

/**
 * Guests over HTTP as suave_app: profiles, bookings linked by email, identity
 * documents encrypted at rest and masked, special personal information only
 * with consent, occasions, the Today screen's read, roles, and a second
 * vendor that reaches none of it. Also pins two UPDATE … RETURNING paths
 * that used to return the wrong shape.
 */
const run = process.env.DB_AVAILABLE === '1' ? describe : describe.skip;

run('guests and today (database)', () => {
  let e: E2eApp;
  let owner: DataSource;
  const suffix = Math.random().toString(36).slice(2, 10);
  const vendors: string[] = [];
  const emails = {
    ownerA: `owner-a-${suffix}@guest.test`,
    deskA: `desk-a-${suffix}@guest.test`,
    houseA: `house-a-${suffix}@guest.test`,
    ownerB: `owner-b-${suffix}@guest.test`,
  };
  const tok: Record<string, string> = {};
  let propertyId: string;
  let protea: string;
  let fynbos: string;
  let planId: string;
  const today = todayIn('Africa/Johannesburg');
  const d = (n: number) => addDays(today, n);

  beforeAll(async () => {
    owner = new DataSource({ type: 'postgres', url: process.env.DATABASE_URL });
    await owner.initialize();
    for (const name of ['A', 'B']) {
      const [{ id }] = await owner.query(`INSERT INTO vendors (name, slug) VALUES ($1, $2) RETURNING id`, [
        `Guests ${name} ${suffix}`, `guests-${name.toLowerCase()}-${suffix}`,
      ]);
      vendors.push(id);
    }
    const member = async (vendorId: string, email: string, role: string) => {
      const [{ id }] = await owner.query(`INSERT INTO users (name, email) VALUES ('Guest Test', $1) RETURNING id`, [email]);
      await owner.query(`INSERT INTO memberships (vendor_id, user_id, role) VALUES ($1, $2, $3)`, [vendorId, id, role]);
    };
    await member(vendors[0], emails.ownerA, 'vendor_owner');
    await member(vendors[0], emails.deskA, 'front_desk');
    await member(vendors[0], emails.houseA, 'housekeeping');
    await member(vendors[1], emails.ownerB, 'vendor_owner');
    e = await bootE2eApp();
    for (const [k, v] of Object.entries(emails)) tok[k] = await e.signIn(v);

    propertyId = (await e.call('POST', '/properties', { name: 'Guest Test House' }, tok.ownerA)).body.id;
    const type = (await e.call('POST', '/room-types', {
      propertyId, name: 'Garden Room', maxOccupancy: 2, bedConfiguration: [{ type: 'queen', count: 1 }],
    }, tok.ownerA)).body.id;
    protea = (await e.call('POST', '/rooms', { roomTypeId: type, name: 'Protea' }, tok.ownerA)).body.id;
    fynbos = (await e.call('POST', '/rooms', { roomTypeId: type, name: 'Fynbos' }, tok.ownerA)).body.id;
    planId = (await e.call('POST', '/rate-plans', { propertyId, name: 'B&B' }, tok.ownerA)).body.id;
    await e.call('PUT', '/rate-prices', { ratePlanId: planId, roomTypeId: type, nightlyCents: 250000 }, tok.ownerA);
  }, 60_000);

  afterAll(async () => {
    await e?.close();
    if (owner?.isInitialized) {
      await owner.query(`UPDATE reservations SET guest_id = NULL WHERE vendor_id = ANY($1)`, [vendors]);
      for (const t of ['guest_consents', 'guest_occasions', 'guests', 'reservation_events', 'reservations', 'rate_prices', 'seasons',
        'rate_plans', 'cancellation_policies', 'rooms', 'room_types', 'properties', 'memberships']) {
        await owner.query(`DELETE FROM ${t} WHERE vendor_id = ANY($1)`, [vendors]);
      }
      const list = Object.values(emails);
      await owner.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [list]);
      await owner.query(`DELETE FROM users WHERE email = ANY($1)`, [list]);
      await owner.query(`DELETE FROM vendors WHERE id = ANY($1)`, [vendors]);
      await owner.destroy();
    }
  });

  let thandi: any;

  it('the desk creates a profile, with E.164 phone and lower-case email', async () => {
    const res = await e.call('POST', '/guests', {
      name: 'Thandi Mokoena', preferredName: 'Thandi', email: 'Thandi@Example.test', phone: '082 555 0199', country: 'za',
      preferences: ['Feather pillows', ' Feather pillows ', ''], tags: ['Returning'],
    }, tok.deskA);
    expect(res.status).toBe(201);
    thandi = res.body;
    expect(thandi).toMatchObject({
      name: 'Thandi Mokoena', email: 'thandi@example.test', phone: '+27825550199', country: 'ZA',
      preferences: ['Feather pillows'], vip: false, special: null, identityKind: null, stays: [], occasions: [],
    });
  });

  it('a booking with the same email joins that profile; a new email makes a new one', async () => {
    const a = await e.call('POST', '/reservations', {
      roomId: protea, ratePlanId: planId, checkIn: d(0), checkOut: d(3), adults: 2, guestName: 'T Mokoena', guestEmail: 'THANDI@example.test',
    }, tok.deskA);
    expect(a.status).toBe(201);
    expect(a.body.guestId).toBe(thandi.id);
    const b = await e.call('POST', '/reservations', {
      roomId: fynbos, ratePlanId: planId, checkIn: d(1), checkOut: d(3), adults: 2, guestName: 'James Whitfield', guestEmail: 'james@example.test',
    }, tok.deskA);
    expect(b.status).toBe(201);
    expect(b.body.guestId).toBeTruthy();
    expect(b.body.guestId).not.toBe(thandi.id);
    const g = (await e.call('GET', `/guests/${thandi.id}`, undefined, tok.deskA)).body;
    expect(g.stays.map((s: any) => s.roomName)).toEqual(['Protea']);
    expect(g.stats).toMatchObject({ stays: 1, nights: 0, spentCents: 0 });
  });

  it('editing a booking\'s guest details returns the booking (was a 404 after the write)', async () => {
    const [r] = (await e.call('GET', `/reservations?propertyId=${propertyId}&from=${d(0)}&to=${d(3)}`, undefined, tok.deskA)).body
      .filter((x: any) => x.roomName === 'Protea');
    const res = await e.call('PATCH', `/reservations/${r.id}`, { notes: 'Late arrival' }, tok.deskA);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: r.id, notes: 'Late arrival', guestId: thandi.id });
  });

  it('a rate plan edit returns the plan, not a list (was [plan])', async () => {
    const res = await e.call('PATCH', `/rate-plans/${planId}`, { name: 'Bed and breakfast' }, tok.ownerA);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(false);
    expect(res.body).toMatchObject({ id: planId, name: 'Bed and breakfast' });
  });

  it('finds guests by name, email or phone', async () => {
    const by = async (q: string) => (await e.call('GET', `/guests?q=${encodeURIComponent(q)}`, undefined, tok.deskA)).body.map((g: any) => g.name);
    expect(await by('mokoena')).toEqual(['Thandi Mokoena']);
    expect(await by('james@')).toEqual(['James Whitfield']);
    expect(await by('082 555')).toEqual(['Thandi Mokoena']);
    expect(await by('100%')).toEqual([]);
  });

  it('stores the identity number encrypted, shows the desk four digits, reveals it to the owner only', async () => {
    const bad = await e.call('PUT', `/guests/${thandi.id}/identity`, { kind: 'sa_id', number: '8001015009088' }, tok.deskA);
    expect(bad.status).toBe(400);
    const ok = await e.call('PUT', `/guests/${thandi.id}/identity`, { kind: 'sa_id', number: '800101 5009 087' }, tok.deskA);
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ identityKind: 'sa_id', identityLast4: '9087' });
    expect(JSON.stringify(ok.body)).not.toContain('8001015009087');
    const [raw] = await owner.query(`SELECT identity::text AS t FROM guests WHERE id = $1`, [thandi.id]);
    expect(raw.t).toContain('"__enc"');
    expect(raw.t).not.toContain('8001015009087');
    expect((await e.call('GET', `/guests/${thandi.id}/identity`, undefined, tok.deskA)).status).toBe(403);
    const shown = await e.call('GET', `/guests/${thandi.id}/identity`, undefined, tok.ownerA);
    expect(shown.body).toMatchObject({ kind: 'sa_id', number: '8001015009087', country: 'ZA' });
  });

  it('refuses allergy notes without consent, keeps them encrypted with it, and drops them when consent is withdrawn', async () => {
    const no = await e.call('PUT', `/guests/${thandi.id}/special`, { allergies: 'Shellfish' }, tok.deskA);
    expect(no.status).toBe(400);
    expect(no.body.message).toMatch(/consent/);

    const yes = await e.call('PUT', `/guests/${thandi.id}/special`, {
      allergies: 'Shellfish', accessibility: 'Ground floor please', consent: { method: 'verbal', wording: 'Agreed at check-in' },
    }, tok.deskA);
    expect(yes.status).toBe(200);
    expect(yes.body.special).toEqual({ allergies: 'Shellfish', accessibility: 'Ground floor please' });
    expect(yes.body.specialConsentAt).toBeTruthy();
    const [raw] = await owner.query(`SELECT special::text AS t FROM guests WHERE id = $1`, [thandi.id]);
    expect(raw.t).toContain('"__enc"');
    expect(raw.t).not.toContain('Shellfish');

    // With consent on file, a later edit needs no new consent.
    const edit = await e.call('PUT', `/guests/${thandi.id}/special`, { allergies: 'Shellfish, peanuts' }, tok.deskA);
    expect(edit.body.special).toEqual({ allergies: 'Shellfish, peanuts' });

    // POST actions answer 201 throughout the API (as reservation status changes do).
    const out = await e.call('POST', `/guests/${thandi.id}/special/withdraw`, { note: 'Asked by email' }, tok.deskA);
    expect(out.status).toBe(201);
    expect(out.body).toMatchObject({ special: null, specialConsentAt: null });
    expect(out.body.consents.map((c: any) => [c.purpose, c.granted])).toEqual([
      ['special_information', false], ['special_information', true],
    ]);
    expect((await e.call('PUT', `/guests/${thandi.id}/special`, { allergies: 'Shellfish' }, tok.deskA)).status).toBe(400);
  });

  it('records occasions, refusing days that do not exist', async () => {
    expect((await e.call('POST', `/guests/${thandi.id}/occasions`, { kind: 'birthday', month: 2, day: 30 }, tok.deskA)).status).toBe(400);
    const tomorrow = d(1);
    const res = await e.call('POST', `/guests/${thandi.id}/occasions`, {
      kind: 'birthday', month: Number(tomorrow.slice(5, 7)), day: Number(tomorrow.slice(8, 10)), year: 1988, note: 'Cake',
    }, tok.deskA);
    expect(res.status).toBe(201);
    expect(res.body.occasions).toHaveLength(1);
  });

  it('Today counts the day and shows the birthday as a guest moment', async () => {
    const res = await e.call('GET', `/today?propertyId=${propertyId}`, undefined, tok.deskA);
    expect(res.status).toBe(200);
    expect(res.body.today).toBe(today);
    expect(res.body.tiles.arrivals).toEqual({ total: 1, checkedIn: 0 });
    expect(res.body.tiles.inHouse).toMatchObject({ rooms: 1, sellable: 2, occupancyPct: 50 });
    expect(res.body.moments[0]).toMatchObject({ guestId: thandi.id, kind: 'birthday', date: d(1) });
    expect(res.body.moments[0].title).toMatch(/^Birthday, \d+(st|nd|rd|th)$/);
  });

  it('marks a VIP and removes an occasion', async () => {
    const vip = await e.call('PATCH', `/guests/${thandi.id}`, { vip: true, vipNote: 'Fourth stay' }, tok.deskA);
    expect(vip.body).toMatchObject({ vip: true, vipNote: 'Fourth stay' });
    const occ = vip.body.occasions[0].id;
    const gone = await e.call('DELETE', `/guests/${thandi.id}/occasions/${occ}`, undefined, tok.deskA);
    expect(gone.status).toBe(200);
    expect(gone.body.occasions).toEqual([]);
    expect((await e.call('DELETE', `/guests/${thandi.id}/occasions/${occ}`, undefined, tok.deskA)).status).toBe(404);
  });

  it('keeps housekeeping out of guest profiles and Today', async () => {
    expect((await e.call('GET', '/guests', undefined, tok.houseA)).status).toBe(403);
    expect((await e.call('GET', `/guests/${thandi.id}`, undefined, tok.houseA)).status).toBe(403);
    expect((await e.call('GET', `/today?propertyId=${propertyId}`, undefined, tok.houseA)).status).toBe(403);
  });

  it('another vendor cannot see or touch these guests', async () => {
    expect((await e.call('GET', '/guests', undefined, tok.ownerB)).body).toEqual([]);
    expect((await e.call('GET', `/guests/${thandi.id}`, undefined, tok.ownerB)).status).toBe(404);
    expect((await e.call('PATCH', `/guests/${thandi.id}`, { vip: false }, tok.ownerB)).status).toBe(404);
    expect((await e.call('GET', `/guests/${thandi.id}/identity`, undefined, tok.ownerB)).status).toBe(404);
    expect((await e.call('GET', `/today?propertyId=${propertyId}`, undefined, tok.ownerB)).status).toBe(404);
  });
});
