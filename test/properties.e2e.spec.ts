import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { bootE2eApp, E2eApp } from './support/e2e-app';

/**
 * Properties, room types and rooms over HTTP, with the API running as
 * suave_app: the CRUD a manager does, the roles that may not, and two vendors
 * that must never see or touch each other's inventory.
 */
const run = process.env.DB_AVAILABLE === '1' ? describe : describe.skip;

run('properties, room types and rooms (database)', () => {
  let e: E2eApp;
  let owner: DataSource;
  const suffix = Math.random().toString(36).slice(2, 10);
  const vendors: string[] = [];
  const emails = {
    ownerA: `owner-a-${suffix}@rooms.test`,
    deskA: `desk-a-${suffix}@rooms.test`,
    ownerB: `owner-b-${suffix}@rooms.test`,
  };
  let ownerA: string;
  let deskA: string;
  let ownerB: string;

  let propertyId: string;
  let suiteId: string;
  let roomId: string;

  beforeAll(async () => {
    owner = new DataSource({ type: 'postgres', url: process.env.DATABASE_URL });
    await owner.initialize();
    const member = async (vendorId: string, email: string, role: string) => {
      const [{ id }] = await owner.query(`INSERT INTO users (name, email) VALUES ('Rooms Test', $1) RETURNING id`, [email]);
      await owner.query(`INSERT INTO memberships (vendor_id, user_id, role) VALUES ($1, $2, $3)`, [vendorId, id, role]);
    };
    for (const name of ['A', 'B']) {
      const [{ id }] = await owner.query(`INSERT INTO vendors (name, slug) VALUES ($1, $2) RETURNING id`, [
        `Rooms ${name} ${suffix}`,
        `rooms-${name.toLowerCase()}-${suffix}`,
      ]);
      vendors.push(id);
    }
    await member(vendors[0], emails.ownerA, 'vendor_owner');
    await member(vendors[0], emails.deskA, 'front_desk');
    await member(vendors[1], emails.ownerB, 'vendor_owner');
    e = await bootE2eApp();
    ownerA = await e.signIn(emails.ownerA);
    deskA = await e.signIn(emails.deskA);
    ownerB = await e.signIn(emails.ownerB);
  }, 60_000);

  afterAll(async () => {
    await e?.close();
    if (owner?.isInitialized) {
      for (const t of ['rooms', 'room_types', 'properties', 'memberships']) {
        await owner.query(`DELETE FROM ${t} WHERE vendor_id = ANY($1)`, [vendors]);
      }
      const list = Object.values(emails);
      await owner.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [list]);
      await owner.query(`DELETE FROM users WHERE email = ANY($1)`, [list]);
      await owner.query(`DELETE FROM vendors WHERE id = ANY($1)`, [vendors]);
      await owner.destroy();
    }
  });

  it('an owner creates a property, with South African defaults and an E.164 phone', async () => {
    const res = await e.call(
      'POST',
      '/properties',
      { name: '  Bosch Villa ', type: 'villa', phone: '082 555 0123', address: { city: 'Franschhoek' } },
      ownerA,
    );
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      name: 'Bosch Villa',
      type: 'villa',
      phone: '+27825550123',
      timezone: 'Africa/Johannesburg',
      checkInTime: '14:00',
      checkOutTime: '10:00',
      status: 'active',
      address: { city: 'Franschhoek' },
    });
    propertyId = res.body.id;
  });

  it('refuses a duplicate property name and a malformed body', async () => {
    expect((await e.call('POST', '/properties', { name: 'bosch villa' }, ownerA)).status).toBe(409);
    expect((await e.call('POST', '/properties', { name: '' }, ownerA)).status).toBe(400);
    expect((await e.call('POST', '/properties', { name: 'X', checkInTime: '25:00' }, ownerA)).status).toBe(400);
    expect((await e.call('POST', '/properties', { name: 'X', phone: '12' }, ownerA)).status).toBe(400);
  });

  it('creates a room type, normalising beds, amenities and code', async () => {
    const res = await e.call(
      'POST',
      '/room-types',
      {
        propertyId,
        name: 'Vineyard Suite',
        code: 'vs',
        maxOccupancy: 3,
        maxAdults: 2,
        maxChildren: 1,
        bedConfiguration: [{ type: 'king', count: 1 }, { type: 'sofa_bed', count: 1 }],
        amenities: ['Pool', ' pool ', 'Vineyard view'],
      },
      ownerA,
    );
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      name: 'Vineyard Suite',
      code: 'VS',
      maxOccupancy: 3,
      bedConfiguration: [{ type: 'king', count: 1 }, { type: 'sofa_bed', count: 1 }],
      amenities: ['Pool', 'Vineyard view'],
      roomCount: 0,
    });
    suiteId = res.body.id;
  });

  it('explains occupancy problems in sentences, and refuses a duplicate code', async () => {
    const bad = await e.call(
      'POST',
      '/room-types',
      { propertyId, name: 'Cramped', maxOccupancy: 4, maxAdults: 4, bedConfiguration: [{ type: 'queen', count: 1 }] },
      ownerA,
    );
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).toContain('The beds sleep 2, fewer than the 4 adults');
    const dup = await e.call(
      'POST',
      '/room-types',
      { propertyId, name: 'Another', code: 'VS', maxOccupancy: 2, bedConfiguration: [{ type: 'queen', count: 1 }] },
      ownerA,
    );
    expect(dup.status).toBe(409);
  });

  it('creates rooms under the room type’s property and refuses a duplicate name', async () => {
    const res = await e.call('POST', '/rooms', { roomTypeId: suiteId, name: 'Chenin', floor: 'Ground' }, ownerA);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ propertyId, roomTypeId: suiteId, name: 'Chenin', active: true, roomTypeCode: 'VS' });
    roomId = res.body.id;
    expect((await e.call('POST', '/rooms', { roomTypeId: suiteId, name: 'chenin' }, ownerA)).status).toBe(409);
  });

  it('reads the whole property in one call, and lists with counts', async () => {
    const one = await e.call('GET', `/properties/${propertyId}`, undefined, ownerA);
    expect(one.status).toBe(200);
    expect(one.body.roomTypes).toHaveLength(1);
    expect(one.body.rooms.map((r: any) => r.name)).toEqual(['Chenin']);
    const list = await e.call('GET', '/properties', undefined, ownerA);
    expect(list.body.find((p: any) => p.id === propertyId)).toMatchObject({ roomTypeCount: 1, roomCount: 1, activeRoomCount: 1 });
  });

  it('updates: a room goes off sale, a room type changes its beds within the rules', async () => {
    const off = await e.call('PATCH', `/rooms/${roomId}`, { active: false }, ownerA);
    expect(off.status).toBe(200);
    expect(off.body.active).toBe(false);
    const ok = await e.call('PATCH', `/room-types/${suiteId}`, { bedConfiguration: [{ type: 'twin', count: 2 }] }, ownerA);
    expect(ok.status).toBe(200);
    expect(ok.body.bedConfiguration).toEqual([{ type: 'twin', count: 2 }]);
    expect((await e.call('PATCH', `/room-types/${suiteId}`, { maxAdults: 3 }, ownerA)).status).toBe(400);
    const prop = await e.call('PATCH', `/properties/${propertyId}`, { checkInTime: '15:00' }, ownerA);
    expect(prop.body.checkInTime).toBe('15:00');
  });

  it('a room cannot move to a room type of another property', async () => {
    const other = await e.call('POST', '/properties', { name: `Second ${suffix}` }, ownerA);
    const type = await e.call(
      'POST',
      '/room-types',
      { propertyId: other.body.id, name: 'Cottage', maxOccupancy: 2, bedConfiguration: [{ type: 'double', count: 1 }] },
      ownerA,
    );
    expect(type.status).toBe(201);
    expect((await e.call('PATCH', `/rooms/${roomId}`, { roomTypeId: type.body.id }, ownerA)).status).toBe(400);
  });

  it('front desk can read the inventory but not change it', async () => {
    expect((await e.call('GET', `/properties/${propertyId}`, undefined, deskA)).status).toBe(200);
    expect((await e.call('GET', `/rooms?propertyId=${propertyId}`, undefined, deskA)).body).toHaveLength(1);
    expect((await e.call('POST', '/properties', { name: 'Nope' }, deskA)).status).toBe(403);
    expect((await e.call('PATCH', `/rooms/${roomId}`, { name: 'Nope' }, deskA)).status).toBe(403);
    expect((await e.call('DELETE', `/rooms/${roomId}`, undefined, deskA)).status).toBe(403);
  });

  it('another vendor cannot see or touch any of it: every id is simply not found', async () => {
    expect((await e.call('GET', '/properties', undefined, ownerB)).body).toEqual([]);
    expect((await e.call('GET', '/rooms', undefined, ownerB)).body).toEqual([]);
    expect((await e.call('GET', `/properties/${propertyId}`, undefined, ownerB)).status).toBe(404);
    expect((await e.call('PATCH', `/properties/${propertyId}`, { name: 'Mine now' }, ownerB)).status).toBe(404);
    expect((await e.call('PATCH', `/rooms/${roomId}`, { name: 'Mine now' }, ownerB)).status).toBe(404);
    expect((await e.call('DELETE', `/room-types/${suiteId}`, undefined, ownerB)).status).toBe(404);
    expect(
      (
        await e.call(
          'POST',
          '/room-types',
          { propertyId, name: 'Squatter', maxOccupancy: 2, bedConfiguration: [{ type: 'queen', count: 1 }] },
          ownerB,
        )
      ).status,
    ).toBe(404);
    expect((await e.call('POST', '/rooms', { roomTypeId: suiteId, name: 'Squatter' }, ownerB)).status).toBe(404);
    const [{ n }] = await owner.query(`SELECT count(*)::int AS n FROM properties WHERE name = 'Mine now'`);
    expect(n).toBe(0);
  });

  it('deletes only from the bottom up', async () => {
    expect((await e.call('DELETE', `/properties/${propertyId}`, undefined, ownerA)).status).toBe(400);
    expect((await e.call('DELETE', `/room-types/${suiteId}`, undefined, ownerA)).status).toBe(400);
    expect((await e.call('DELETE', `/rooms/${roomId}`, undefined, ownerA)).status).toBe(200);
    expect((await e.call('DELETE', `/room-types/${suiteId}`, undefined, ownerA)).status).toBe(200);
    expect((await e.call('DELETE', `/properties/${propertyId}`, undefined, ownerA)).status).toBe(200);
    expect((await e.call('GET', `/properties/${propertyId}`, undefined, ownerA)).status).toBe(404);
    // The name is free again once the property is gone.
    expect((await e.call('POST', '/properties', { name: 'Bosch Villa' }, ownerA)).status).toBe(201);
  });

  it('rejects ids that are not uuids before they reach the database', async () => {
    expect((await e.call('GET', '/properties/not-a-uuid', undefined, ownerA)).status).toBe(400);
    expect((await e.call('GET', '/rooms?propertyId=nope', undefined, ownerA)).status).toBe(400);
  });
});
