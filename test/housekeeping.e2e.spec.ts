import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { bootE2eApp, E2eApp } from './support/e2e-app';
import { todayIn } from '../src/modules/rates/rates.service';

/**
 * Housekeeping and maintenance over HTTP, as suave_app: a checkout leaves the
 * room dirty with a departure clean due, housekeeping cleans it, a manager
 * inspects it, maintenance takes it out of order (which stops it being sold)
 * and resolving the ticket brings it back as dirty. Roles that may not, and a
 * second vendor that must see nothing.
 */
const run = process.env.DB_AVAILABLE === '1' ? describe : describe.skip;

run('housekeeping and maintenance (database)', () => {
  let e: E2eApp;
  let owner: DataSource;
  const suffix = Math.random().toString(36).slice(2, 10);
  const vendors: string[] = [];
  const emails = {
    ownerA: `owner-a-${suffix}@hk.test`, deskA: `desk-a-${suffix}@hk.test`, hkA: `hk-a-${suffix}@hk.test`,
    mxA: `mx-a-${suffix}@hk.test`, ownerB: `owner-b-${suffix}@hk.test`,
  };
  const tok: Record<keyof typeof emails, string> = {} as any;
  const users: Record<string, string> = {};
  let propertyId: string;
  let roomTypeId: string;
  let roomId: string;
  let otherRoomId: string;
  let stayId: string;
  const today = todayIn('Africa/Johannesburg');
  const plus = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

  beforeAll(async () => {
    owner = new DataSource({ type: 'postgres', url: process.env.DATABASE_URL });
    await owner.initialize();
    for (const name of ['A', 'B']) {
      const [{ id }] = await owner.query(`INSERT INTO vendors (name, slug) VALUES ($1, $2) RETURNING id`, [`HK ${name} ${suffix}`, `hk-${name.toLowerCase()}-${suffix}`]);
      vendors.push(id);
    }
    const member = async (key: keyof typeof emails, vendorId: string, role: string) => {
      const [{ id }] = await owner.query(`INSERT INTO users (name, email) VALUES ($1, $2) RETURNING id`, [`HK ${key}`, emails[key]]);
      await owner.query(`INSERT INTO memberships (vendor_id, user_id, role) VALUES ($1, $2, $3)`, [vendorId, id, role]);
      users[key] = id;
    };
    await member('ownerA', vendors[0], 'vendor_owner');
    await member('deskA', vendors[0], 'front_desk');
    await member('hkA', vendors[0], 'housekeeping');
    await member('mxA', vendors[0], 'maintenance');
    await member('ownerB', vendors[1], 'vendor_owner');
    [{ id: propertyId }] = await owner.query(`INSERT INTO properties (vendor_id, name) VALUES ($1, 'Kloof Test') RETURNING id`, [vendors[0]]);
    [{ id: roomTypeId }] = await owner.query(
      `INSERT INTO room_types (vendor_id, property_id, name, max_occupancy) VALUES ($1, $2, 'Garden Suite', 2) RETURNING id`, [vendors[0], propertyId],
    );
    [{ id: roomId }] = await owner.query(
      `INSERT INTO rooms (vendor_id, property_id, room_type_id, name, sort_order) VALUES ($1, $2, $3, 'Fynbos', 1) RETURNING id`, [vendors[0], propertyId, roomTypeId],
    );
    [{ id: otherRoomId }] = await owner.query(
      `INSERT INTO rooms (vendor_id, property_id, room_type_id, name, sort_order, hk_status) VALUES ($1, $2, $3, 'Protea', 2, 'dirty') RETURNING id`,
      [vendors[0], propertyId, roomTypeId],
    );
    // Arriving today into a room housekeeping still has down as dirty.
    await owner.query(`UPDATE rooms SET hk_status = 'dirty' WHERE id = $1`, [roomId]);
    [{ id: stayId }] = await owner.query(
      `INSERT INTO reservations (vendor_id, property_id, room_id, room_type_id, reference, status, check_in, check_out, adults, guest_name, total_cents)
       VALUES ($1, $2, $3, $4, $5, 'confirmed', $6::date, $7::date, 2, 'Naledi Dube', 300000) RETURNING id`,
      [vendors[0], propertyId, roomId, roomTypeId, `HK-${suffix}`.toUpperCase(), today, plus(2)],
    );
    e = await bootE2eApp();
    for (const k of Object.keys(emails) as (keyof typeof emails)[]) tok[k] = await e.signIn(emails[k]);
  }, 90_000);

  afterAll(async () => {
    await e?.close();
    if (owner?.isInitialized) {
      // room_status_events refuses DELETE by trigger, by design; these are
      // throwaway vendors, so the cleanup turns triggers off for itself only.
      await owner.transaction(async (m) => {
        await m.query(`SET LOCAL session_replication_role = replica`);
        for (const t of ['room_status_events', 'housekeeping_tasks', 'maintenance_tickets', 'ledger_entries', 'folio_postings',
          'folios', 'accounts', 'payment_events', 'payments', 'reservation_events', 'reservations', 'guests', 'rooms', 'room_types',
          'properties', 'memberships']) {
          await m.query(`DELETE FROM ${t} WHERE vendor_id = ANY($1)`, [vendors]);
        }
      });
      const list = Object.values(emails);
      await owner.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [list]);
      await owner.query(`DELETE FROM users WHERE email = ANY($1)`, [list]);
      await owner.query(`DELETE FROM vendors WHERE id = ANY($1)`, [vendors]);
      await owner.destroy();
    }
  });

  const board = async (token = tok.hkA) => {
    const res = await e.call('GET', `/housekeeping/board?propertyId=${propertyId}`, undefined, token);
    expect(res.status).toBe(200);
    return res.body;
  };
  const roomRow = async (id = roomId) => (await board()).rooms.find((r: any) => r.roomId === id);

  it('shows the arrival into a dirty room first, with the party but no guest name', async () => {
    const b = await board();
    expect(b.today).toBe(today);
    expect(b.rooms[0]).toMatchObject({ roomId, hkStatus: 'dirty', occupancy: 'arriving', rank: 0, arrival: { adults: 2, nights: 2 } });
    expect(JSON.stringify(b)).not.toContain('Naledi');
    expect(b.summary).toMatchObject({ toClean: 2, arrivals: 1, arrivalsReady: 0 });
  });

  it('every staff role reads the board; another vendor finds nothing', async () => {
    for (const t of [tok.ownerA, tok.deskA, tok.mxA]) {
      expect((await e.call('GET', `/housekeeping/board?propertyId=${propertyId}`, undefined, t)).status).toBe(200);
    }
    expect((await e.call('GET', `/housekeeping/board?propertyId=${propertyId}`, undefined, tok.ownerB)).status).toBe(404);
    expect((await e.call('POST', `/rooms/${roomId}/status`, { to: 'clean' }, tok.ownerB)).status).toBe(404);
    expect((await e.call('GET', `/maintenance/tickets?propertyId=${propertyId}`, undefined, tok.ownerB)).body).toEqual([]);
  });

  it('checking a guest into a dirty room warns the desk but lets them', async () => {
    const res = await e.call('POST', `/reservations/${stayId}/status`, { to: 'checked_in' }, tok.deskA);
    expect(res.status).toBe(201);
    expect(res.body.warnings).toEqual(expect.arrayContaining([expect.stringMatching(/Fynbos is marked dirty/)]));
    expect(await roomRow()).toMatchObject({ occupancy: 'stayover', arrival: null });
  });

  it('a checkout makes the room dirty with one departure clean due today, even if replayed', async () => {
    // Clean it first so the checkout's own move is visible.
    expect((await e.call('POST', `/rooms/${roomId}/status`, { to: 'clean' }, tok.hkA)).status).toBe(201);
    const res = await e.call('POST', `/reservations/${stayId}/status`, { to: 'checked_out' }, tok.deskA);
    expect(res.status).toBe(201);
    const row = await roomRow();
    expect(row.hkStatus).toBe('dirty');
    const cleans = row.tasks.filter((t: any) => t.kind === 'departure_clean');
    expect(cleans).toHaveLength(1);
    expect(cleans[0]).toMatchObject({ status: 'open', dueDate: today });
    const hist = await e.call('GET', `/rooms/${roomId}/status-history`, undefined, tok.deskA);
    expect(hist.body[0]).toMatchObject({ from: 'clean', to: 'dirty', reason: 'Guest checked out' });
  });

  it('housekeeping finishes the departure clean, which cleans the room; it cannot inspect its own work', async () => {
    const row = await roomRow();
    const task = row.tasks.find((t: any) => t.kind === 'departure_clean');
    expect((await e.call('PATCH', `/housekeeping/tasks/${task.id}`, { assignedUserId: users.hkA }, tok.ownerA)).body)
      .toMatchObject({ assignedUserId: users.hkA, assigneeName: 'HK hkA' });
    expect((await e.call('PATCH', `/housekeeping/tasks/${task.id}`, { status: 'in_progress' }, tok.hkA)).status).toBe(200);
    const done = await e.call('PATCH', `/housekeeping/tasks/${task.id}`, { status: 'done' }, tok.hkA);
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ status: 'done', roomStatus: 'clean' });
    expect((await e.call('PATCH', `/housekeeping/tasks/${task.id}`, { status: 'open' }, tok.hkA)).status).toBe(400);
    const inspect = await e.call('POST', `/rooms/${roomId}/status`, { to: 'inspected' }, tok.hkA);
    expect(inspect.status).toBe(403);
    expect((await e.call('POST', `/rooms/${roomId}/status`, { to: 'inspected' }, tok.ownerA)).body).toMatchObject({ hkStatus: 'inspected' });
  });

  it('refuses work given to someone who does not work here, and roles that may not touch tickets', async () => {
    const bad = await e.call('POST', '/housekeeping/tasks', { roomId, kind: 'turndown', assignedUserId: users.ownerB }, tok.ownerA);
    expect(bad.status).toBe(400);
    expect((await e.call('POST', '/housekeeping/tasks', { roomId, kind: 'other' }, tok.deskA)).status).toBe(400);
    expect((await e.call('POST', '/housekeeping/tasks', { roomId, kind: 'turndown' }, tok.mxA)).status).toBe(403);
    const t = await e.call('POST', '/housekeeping/tasks', { roomId, kind: 'turndown' }, tok.deskA);
    expect(t.status).toBe(201);
    expect((await e.call('POST', '/housekeeping/tasks', { roomId, kind: 'turndown' }, tok.deskA)).status).toBe(400);
  });

  it('the desk reports a fault but cannot take the room out of order or close the ticket', async () => {
    const plain = await e.call('POST', '/maintenance/tickets', { propertyId, roomId, title: 'Tap drips' }, tok.deskA);
    expect(plain.status).toBe(201);
    expect(plain.body).toMatchObject({ status: 'open', takesRoomOutOfOrder: false, roomName: 'Fynbos', reportedBy: 'HK deskA' });
    expect((await e.call('POST', '/maintenance/tickets', { propertyId, roomId, title: 'Leak', outOfOrder: true }, tok.deskA)).status).toBe(403);
    expect((await e.call('PATCH', `/maintenance/tickets/${plain.body.id}`, { status: 'resolved' }, tok.deskA)).status).toBe(403);
    const fixed = await e.call('PATCH', `/maintenance/tickets/${plain.body.id}`, { status: 'resolved', resolutionNote: 'New washer' }, tok.mxA);
    expect(fixed.body).toMatchObject({ status: 'resolved', resolutionNote: 'New washer' });
    expect(fixed.body.resolvedAt).toBeTruthy();
  });

  let leak: string;
  it('maintenance takes the room out of order with a ticket, and it can no longer be sold', async () => {
    // A future booking in the room is named so the desk can move it.
    await owner.query(
      `INSERT INTO reservations (vendor_id, property_id, room_id, room_type_id, reference, status, check_in, check_out, adults, guest_name, total_cents)
       VALUES ($1, $2, $3, $4, $5, 'confirmed', $6::date, $7::date, 2, 'Later Guest', 200000)`,
      [vendors[0], propertyId, roomId, roomTypeId, `HL-${suffix}`.toUpperCase(), plus(3), plus(5)],
    );
    const res = await e.call('POST', '/maintenance/tickets',
      { propertyId, roomId, title: 'Geyser burst', priority: 'urgent', outOfOrder: true, outOfOrderUntil: plus(4) }, tok.mxA);
    expect(res.status).toBe(201);
    leak = res.body.id;
    expect(res.body.warnings).toEqual([expect.stringMatching(/Later Guest.*move it/)]);
    const row = await roomRow();
    expect(row).toMatchObject({ hkStatus: 'out_of_order', outOfOrderReason: 'Geyser burst', outOfOrderUntil: plus(4) });
    expect(row.tickets.map((t: any) => t.id)).toContain(leak);

    const sell = (checkIn: string, checkOut: string) => e.call('POST', '/reservations', {
      roomId, checkIn, checkOut, adults: 2, guestName: 'Walk In', status: 'confirmed', totalCents: 150000,
    }, tok.ownerA);
    const refused = await sell(plus(1), plus(2));
    expect(refused.status).toBe(400);
    expect(String(refused.body.message)).toMatch(/Fynbos is out of order until/);
    const avail = await e.call('GET', `/availability?propertyId=${propertyId}&checkIn=${plus(1)}&checkOut=${plus(2)}`, undefined, tok.deskA);
    expect(avail.body.find((r: any) => r.id === roomId)).toMatchObject({ outOfOrder: true, free: false });
    // Arriving the night it is back is fine.
    expect((await sell(plus(10), plus(11))).status).toBe(201);
    // Housekeeping cannot clean a room that is out of service.
    expect((await e.call('POST', `/rooms/${roomId}/status`, { to: 'clean' }, tok.hkA)).status).toBe(400);
  });

  it('resolving the ticket brings the room back as dirty, with the story in its history', async () => {
    const res = await e.call('PATCH', `/maintenance/tickets/${leak}`, { status: 'resolved', resolutionNote: 'Geyser replaced' }, tok.mxA);
    expect(res.status).toBe(200);
    const row = await roomRow();
    expect(row).toMatchObject({ hkStatus: 'dirty', outOfOrderReason: null, outOfOrderUntil: null });
    const hist = (await e.call('GET', `/rooms/${roomId}/status-history`, undefined, tok.ownerA)).body;
    expect(hist.slice(0, 2).map((h: any) => [h.from, h.to])).toEqual([['out_of_order', 'dirty'], ['inspected', 'out_of_order']]);
    expect(hist[1].ticketId).toBe(leak);
  });

  it('a stayover service is recorded once a day and cleans a dirty room', async () => {
    const first = await e.call('POST', `/rooms/${otherRoomId}/serviced`, undefined, tok.hkA);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ kind: 'stayover', status: 'done', roomStatus: 'clean' });
    const again = await e.call('POST', `/rooms/${otherRoomId}/serviced`, undefined, tok.hkA);
    expect(again.body.id).toBe(first.body.id);
    expect((await e.call('POST', `/rooms/${otherRoomId}/serviced`, undefined, tok.mxA)).status).toBe(403);
  });

  it('lists the people work can be given to', async () => {
    const staff = (await e.call('GET', '/housekeeping/staff', undefined, tok.ownerA)).body;
    expect(staff.map((s: any) => s.id).sort()).toEqual([users.ownerA, users.hkA, users.mxA].sort());
  });
});
