import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { bootE2eApp, E2eApp } from './support/e2e-app';
import { addDays } from '../src/modules/rates/quote.engine';
import { todayIn } from '../src/modules/rates/rates.service';

/**
 * Reservations over HTTP as suave_app: booking at a quoted price, the 409 a
 * double booking gets, enquiries that hold nothing, moves, the status machine,
 * holds that lapse, roles, and a second vendor that cannot reach any of it.
 */
const run = process.env.DB_AVAILABLE === '1' ? describe : describe.skip;

run('reservations (database)', () => {
  let e: E2eApp;
  let owner: DataSource;
  const suffix = Math.random().toString(36).slice(2, 10);
  const vendors: string[] = [];
  const emails = {
    ownerA: `owner-a-${suffix}@res.test`,
    deskA: `desk-a-${suffix}@res.test`,
    houseA: `house-a-${suffix}@res.test`,
    ownerB: `owner-b-${suffix}@res.test`,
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
        `Res ${name} ${suffix}`, `res-${name.toLowerCase()}-${suffix}`,
      ]);
      vendors.push(id);
    }
    const member = async (vendorId: string, email: string, role: string) => {
      const [{ id }] = await owner.query(`INSERT INTO users (name, email) VALUES ('Res Test', $1) RETURNING id`, [email]);
      await owner.query(`INSERT INTO memberships (vendor_id, user_id, role) VALUES ($1, $2, $3)`, [vendorId, id, role]);
    };
    await member(vendors[0], emails.ownerA, 'vendor_owner');
    await member(vendors[0], emails.deskA, 'front_desk');
    await member(vendors[0], emails.houseA, 'housekeeping');
    await member(vendors[1], emails.ownerB, 'vendor_owner');
    e = await bootE2eApp();
    for (const [k, v] of Object.entries(emails)) tok[k] = await e.signIn(v);

    propertyId = (await e.call('POST', '/properties', { name: 'Kloof Test House' }, tok.ownerA)).body.id;
    const type = (await e.call('POST', '/room-types', {
      propertyId, name: 'Garden Room', maxOccupancy: 2, bedConfiguration: [{ type: 'queen', count: 1 }],
    }, tok.ownerA)).body.id;
    protea = (await e.call('POST', '/rooms', { roomTypeId: type, name: 'Protea' }, tok.ownerA)).body.id;
    fynbos = (await e.call('POST', '/rooms', { roomTypeId: type, name: 'Fynbos' }, tok.ownerA)).body.id;
    planId = (await e.call('POST', '/rate-plans', { propertyId, name: 'B&B', minStay: 2 }, tok.ownerA)).body.id;
    await e.call('PUT', '/rate-prices', { ratePlanId: planId, roomTypeId: type, nightlyCents: 300000 }, tok.ownerA);
  }, 60_000);

  afterAll(async () => {
    await e?.close();
    if (owner?.isInitialized) {
      // Every booking now makes or joins a guest profile, which must go before its vendor.
      for (const t of ['reservation_events', 'reservations', 'guest_consents', 'guest_occasions', 'guests', 'rate_prices', 'seasons', 'rate_plans', 'cancellation_policies',
        'rooms', 'room_types', 'properties', 'memberships']) {
        await owner.query(`DELETE FROM ${t} WHERE vendor_id = ANY($1)`, [vendors]);
      }
      const list = Object.values(emails);
      await owner.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [list]);
      await owner.query(`DELETE FROM users WHERE email = ANY($1)`, [list]);
      await owner.query(`DELETE FROM vendors WHERE id = ANY($1)`, [vendors]);
      await owner.destroy();
    }
  });

  const book = (body: Record<string, unknown>, token = tok.deskA) =>
    e.call('POST', '/reservations', { roomId: protea, ratePlanId: planId, adults: 2, guestName: 'Thandi Mokoena', ...body }, token);

  let first: any;

  it('the desk books a confirmed stay at the quoted price, with a reference and a history', async () => {
    const res = await book({ checkIn: d(30), checkOut: d(33), guestPhone: '082 555 0199', guestEmail: 'Thandi@Example.test' });
    expect(res.status).toBe(201);
    first = res.body;
    expect(first).toMatchObject({
      status: 'confirmed', checkIn: d(30), checkOut: d(33), roomName: 'Protea', ratePlanName: 'B&B', totalCents: 900000,
      guestPhone: '+27825550199', guestEmail: 'thandi@example.test',
    });
    expect(first.reference).toMatch(/^KT-[A-Z0-9]{5}$/);
    expect(first.quote.nights).toHaveLength(3);
    expect(first.events).toEqual([expect.objectContaining({ kind: 'status', fromStatus: null, toStatus: 'confirmed', actor: 'Res Test' })]);
  });

  it('refuses a double booking with a 409 that names the booking in the way', async () => {
    const res = await book({ checkIn: d(31), checkOut: d(34), guestName: 'Second Guest' });
    expect(res.status).toBe(409);
    expect(res.body.message).toContain(first.reference);
    expect(res.body.message).toContain('Protea is already confirmed');
    // Back to back is fine.
    expect((await book({ checkIn: d(33), checkOut: d(35), guestName: 'Next Guest' })).status).toBe(201);
  });

  it('refuses what the rates refuse, unless an owner overrides', async () => {
    const short = await book({ roomId: fynbos, checkIn: d(40), checkOut: d(41) });
    expect(short.status).toBe(400);
    expect(JSON.stringify(short.body)).toContain('need at least 2 nights');
    expect((await book({ roomId: fynbos, checkIn: d(40), checkOut: d(41), override: true })).status).toBe(403);
    const ok = await book({ roomId: fynbos, checkIn: d(40), checkOut: d(41), override: true }, tok.ownerA);
    expect(ok.status).toBe(201);
    expect(ok.body.events[0].note).toBe('Sold with restrictions overridden');
    expect((await book({ roomId: fynbos, checkIn: d(50), checkOut: d(52), adults: 3 })).status).toBe(400);
    expect((await book({ checkIn: d(-3), checkOut: d(-1) })).status).toBe(400);
  });

  it('lets an enquiry sit on booked nights, but not become a booking until the room is free', async () => {
    const enq = await book({ status: 'enquiry', checkIn: d(31), checkOut: d(33), guestName: 'Maybe' });
    expect(enq.status).toBe(201);
    const promote = await e.call('POST', `/reservations/${enq.body.id}/status`, { to: 'hold' }, tok.deskA);
    expect(promote.status).toBe(409);
    const cancel = await e.call('POST', `/reservations/${first.id}/status`, { to: 'cancelled', reason: 'Flight changed' }, tok.deskA);
    expect(cancel.status).toBe(201);
    expect(cancel.body).toMatchObject({ status: 'cancelled', cancellationReason: 'Flight changed' });
    const held = await e.call('POST', `/reservations/${enq.body.id}/status`, { to: 'hold', holdHours: 24 }, tok.deskA);
    expect(held.status).toBe(201);
    expect(held.body.status).toBe('hold');
    expect(new Date(held.body.holdExpiresAt).getTime()).toBeGreaterThan(Date.now() + 23 * 3600_000);
  });

  it('a lapsed hold frees the room by itself', async () => {
    const hold = await book({ roomId: fynbos, status: 'hold', checkIn: d(60), checkOut: d(62), guestName: 'Pencilled' });
    expect(hold.status).toBe(201);
    await owner.query(`UPDATE reservations SET hold_expires_at = now() - interval '1 minute' WHERE id = $1`, [hold.body.id]);
    // The write path sweeps before it checks, so the room is bookable at once.
    expect((await book({ roomId: fynbos, checkIn: d(60), checkOut: d(62), guestName: 'Real' })).status).toBe(201);
    const after = await e.call('GET', `/reservations/${hold.body.id}`, undefined, tok.deskA);
    expect(after.body).toMatchObject({ status: 'cancelled', cancellationReason: 'Hold expired' });
  });

  it('moves a stay to another room and other nights, re-pricing it, and refuses a move onto a booking', async () => {
    const res = await book({ roomId: fynbos, checkIn: d(70), checkOut: d(72), guestName: 'Mover' });
    const moved = await e.call('POST', `/reservations/${res.body.id}/change`, { roomId: protea, checkIn: d(70), checkOut: d(73) }, tok.deskA);
    expect(moved.status).toBe(201);
    expect(moved.body).toMatchObject({ roomName: 'Protea', checkOut: d(73), totalCents: 900000 });
    expect(moved.body.events.at(-1)).toMatchObject({ kind: 'change' });
    expect(moved.body.events.at(-1).note).toContain('Fynbos → Protea');
    const clash = await book({ roomId: fynbos, checkIn: d(80), checkOut: d(82), guestName: 'Blocker' });
    expect(clash.status).toBe(201);
    const onto = await e.call('POST', `/reservations/${res.body.id}/change`, { roomId: fynbos, checkIn: d(80), checkOut: d(82) }, tok.deskA);
    expect(onto.status).toBe(409);
  });

  it('walks the status machine and refuses what it does not allow', async () => {
    const res = await book({ roomId: fynbos, checkIn: d(0), checkOut: d(2), guestName: 'Arriving', override: true }, tok.ownerA);
    expect(res.status).toBe(201);
    const id = res.body.id;
    expect((await e.call('POST', `/reservations/${id}/status`, { to: 'checked_out' }, tok.deskA)).status).toBe(400);
    const inn = await e.call('POST', `/reservations/${id}/status`, { to: 'checked_in' }, tok.deskA);
    expect(inn.status).toBe(201);
    expect(inn.body.checkedInAt).toBeTruthy();
    expect((await e.call('POST', `/reservations/${id}/change`, { checkIn: d(1) }, tok.deskA)).status).toBe(400);
    const out = await e.call('POST', `/reservations/${id}/status`, { to: 'checked_out' }, tok.deskA);
    expect(out.body.status).toBe('checked_out');
    expect((await e.call('POST', `/reservations/${id}/status`, { to: 'cancelled' }, tok.deskA)).status).toBe(400);
    const future = await book({ roomId: fynbos, checkIn: d(90), checkOut: d(92), guestName: 'Later' });
    expect((await e.call('POST', `/reservations/${future.body.id}/status`, { to: 'checked_in' }, tok.deskA)).body.message)
      .toMatch(/Too early to check in/);
  });

  it('lists the grid, shows availability, and refuses to delete a booked room', async () => {
    const list = await e.call('GET', `/reservations?propertyId=${propertyId}&from=${d(29)}&to=${d(36)}`, undefined, tok.deskA);
    expect(list.status).toBe(200);
    expect(list.body.every((r: any) => !['cancelled', 'no_show'].includes(r.status))).toBe(true);
    const all = await e.call('GET', `/reservations?propertyId=${propertyId}&from=${d(29)}&to=${d(36)}&includeCancelled=true`, undefined, tok.deskA);
    expect(all.body.length).toBeGreaterThan(list.body.length);
    const avail = await e.call('GET', `/availability?propertyId=${propertyId}&checkIn=${d(31)}&checkOut=${d(33)}`, undefined, tok.deskA);
    expect(avail.body.map((r: any) => [r.name, r.free]).sort()).toEqual([['Fynbos', true], ['Protea', false]]);
    expect((await e.call('DELETE', `/rooms/${protea}`, undefined, tok.ownerA)).status).toBe(400);
  });

  it('housekeeping cannot read bookings; another vendor cannot see or touch them', async () => {
    expect((await e.call('GET', `/reservations/${first.id}`, undefined, tok.houseA)).status).toBe(403);
    expect((await e.call('GET', `/reservations/${first.id}`, undefined, tok.ownerB)).status).toBe(404);
    expect((await e.call('POST', `/reservations/${first.id}/status`, { to: 'confirmed' }, tok.ownerB)).status).toBe(404);
    expect((await e.call('POST', '/reservations', { roomId: protea, adults: 1, guestName: 'X', checkIn: d(100), checkOut: d(101), totalCents: 1 }, tok.ownerB)).status).toBe(404);
    const list = await e.call('GET', `/reservations?propertyId=${propertyId}&from=${d(0)}&to=${d(120)}`, undefined, tok.ownerB);
    expect(list.body).toEqual([]);
  });
});
