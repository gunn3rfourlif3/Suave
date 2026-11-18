import 'reflect-metadata';
import { DataSource, QueryRunner } from 'typeorm';

/**
 * The double-booking guarantee, proven against a real database.
 *
 * Most cases run in one rolled-back transaction (pattern: properties-schema).
 * The race case cannot: it needs two connections and a commit, because the
 * point is that two requests that each checked "the room is free" cannot both
 * succeed. Its rows are committed under a throwaway vendor and removed after.
 */
const run = process.env.DB_AVAILABLE === '1' ? describe : describe.skip;
const URL = () => process.env.DATABASE_URL ?? 'postgres://suave:suave@localhost:5434/suave';

run('reservations schema (database)', () => {
  let ds: DataSource;
  let q: QueryRunner;
  const sql = <T = any>(text: string, params: unknown[] = []): Promise<T[]> => q.query(text, params);
  const asApp = async (vendorId: string | null) => {
    await sql(`SET LOCAL ROLE suave_app`);
    await sql(`SELECT set_config('app.current_vendor_id', $1, true)`, [vendorId ?? '']);
  };
  const asOwner = () => sql(`RESET ROLE`);
  async function refused(text: string, params: unknown[] = []): Promise<string> {
    await sql('SAVEPOINT expect_fail');
    try {
      await sql(text, params);
    } catch (e: any) {
      await sql('ROLLBACK TO SAVEPOINT expect_fail');
      return String(e?.message ?? e);
    }
    await sql('RELEASE SAVEPOINT expect_fail');
    throw new Error(`expected failure, but it succeeded: ${text}`);
  }

  let vA: string, vB: string, pA: string, pA2: string, pB: string;
  let tA: string, tA2: string, tB: string, roomA: string, roomA2: string, roomOther: string, roomB: string;
  let n = 0;
  /** Insert a reservation as the owner role; returns its id. */
  const book = async (o: { room?: string; status?: string; inn: string; out: string; vendor?: string; prop?: string; type?: string; hold?: string }) => {
    n += 1;
    const [{ id }] = await sql(
      `INSERT INTO reservations (vendor_id, property_id, room_id, room_type_id, reference, status, check_in, check_out,
                                 adults, guest_name, hold_expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 2, 'Guest', $9) RETURNING id`,
      [o.vendor ?? vA, o.prop ?? pA, o.room ?? roomA, o.type ?? tA, `T-${n}`, o.status ?? 'confirmed', o.inn, o.out,
        o.hold ?? (o.status === 'hold' ? '2099-01-01' : null)],
    );
    return id as string;
  };
  const bookSql = (status: string, inn: string, out: string, room = roomA) =>
    refused(
      `INSERT INTO reservations (vendor_id, property_id, room_id, room_type_id, reference, status, check_in, check_out,
                                 adults, guest_name, hold_expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 2, 'Clash', '2099-01-01')`,
      [vA, pA, room, tA, `X-${++n}`, status, inn, out],
    );

  beforeAll(async () => {
    ds = new DataSource({ type: 'postgres', url: URL() });
    await ds.initialize();
    q = ds.createQueryRunner();
    await q.connect();
    const [mig] = await q.query(`SELECT to_regclass('public.reservations') AS t`);
    if (!mig?.t) throw new Error('Run `npm run migration:run` first: the reservations table is not there.');
    await q.startTransaction();
    [{ id: vA }] = await sql(`INSERT INTO vendors (name) VALUES ('Res A') RETURNING id`);
    [{ id: vB }] = await sql(`INSERT INTO vendors (name) VALUES ('Res B') RETURNING id`);
    const prop = async (v: string, name: string) => (await sql(`INSERT INTO properties (vendor_id, name) VALUES ($1, $2) RETURNING id`, [v, name]))[0].id;
    pA = await prop(vA, 'A'); pA2 = await prop(vA, 'A2'); pB = await prop(vB, 'B');
    const type = async (v: string, p: string) =>
      (await sql(`INSERT INTO room_types (vendor_id, property_id, name, max_occupancy, bed_configuration)
                  VALUES ($1, $2, 'Suite', 2, '[{"type":"queen","count":1}]') RETURNING id`, [v, p]))[0].id;
    tA = await type(vA, pA); tA2 = await type(vA, pA2); tB = await type(vB, pB);
    const room = async (v: string, p: string, t: string, name: string) =>
      (await sql(`INSERT INTO rooms (vendor_id, property_id, room_type_id, name) VALUES ($1, $2, $3, $4) RETURNING id`, [v, p, t, name]))[0].id;
    roomA = await room(vA, pA, tA, 'Protea'); roomOther = await room(vA, pA, tA, 'Fynbos');
    roomA2 = await room(vA, pA2, tA2, 'Elsewhere'); roomB = await room(vB, pB, tB, 'B Room');
    await book({ inn: '2030-03-10', out: '2030-03-14' }); // the stay everything below collides with, or not
  });

  afterAll(async () => {
    if (q?.isTransactionActive) await q.rollbackTransaction();
    await q?.release();
    await ds?.destroy();
  });

  afterEach(async () => {
    if (q.isTransactionActive) await asOwner();
  });

  it('refuses any overlapping hold, confirmed or checked-in stay in the same room', async () => {
    for (const status of ['hold', 'confirmed', 'checked_in']) {
      for (const [inn, out] of [['2030-03-10', '2030-03-14'], ['2030-03-08', '2030-03-11'], ['2030-03-13', '2030-03-20'],
        ['2030-03-11', '2030-03-12'], ['2030-03-01', '2030-03-31']]) {
        expect(await bookSql(status, inn, out)).toMatch(/ex_reservations_no_double_booking/);
      }
    }
  });

  it('lets a guest arrive on the day the last one leaves, and the night before they arrive', async () => {
    await book({ inn: '2030-03-14', out: '2030-03-16' });
    await book({ inn: '2030-03-07', out: '2030-03-10' });
  });

  it('lets the same nights be sold in another room', async () => {
    await book({ room: roomOther, inn: '2030-03-10', out: '2030-03-14' });
  });

  it('does not let enquiries, cancellations, no-shows or departed stays hold the room', async () => {
    for (const status of ['enquiry', 'cancelled', 'no_show', 'checked_out']) {
      await book({ status, inn: '2030-03-11', out: '2030-03-13' });
    }
  });

  it('refuses to bring a cancelled stay back over a live one', async () => {
    const id = await book({ status: 'cancelled', inn: '2030-03-12', out: '2030-03-13' });
    expect(await refused(`UPDATE reservations SET status = 'confirmed' WHERE id = $1`, [id])).toMatch(/ex_reservations_no_double_booking/);
    expect(await refused(`UPDATE reservations SET check_in = '2030-03-09' WHERE check_in = '2030-03-14' AND room_id = $1 AND status = 'confirmed'`, [roomA]))
      .toMatch(/ex_reservations_no_double_booking/);
  });

  it('refuses impossible dates and a hold with no expiry', async () => {
    expect(await refused(`UPDATE reservations SET check_out = check_in WHERE room_id = $1`, [roomA])).toMatch(/ck_reservations_dates/);
    expect(await refused(`UPDATE reservations SET status = 'hold', hold_expires_at = NULL WHERE room_id = $1 AND check_in = '2030-03-10'`, [roomA]))
      .toMatch(/ck_reservations_hold_expiry/);
  });

  it('a reservation cannot use a room or room type of another property or vendor', async () => {
    expect(await refused(
      `INSERT INTO reservations (vendor_id, property_id, room_id, room_type_id, reference, status, check_in, check_out, adults, guest_name)
       VALUES ($1, $2, $3, $4, 'F-1', 'confirmed', '2031-01-01', '2031-01-02', 1, 'X')`, [vA, pA, roomA2, tA],
    )).toMatch(/fk_reservations_room_same_property/);
    expect(await refused(
      `INSERT INTO reservations (vendor_id, property_id, room_id, room_type_id, reference, status, check_in, check_out, adults, guest_name)
       VALUES ($1, $2, $3, $4, 'F-2', 'confirmed', '2031-01-01', '2031-01-02', 1, 'X')`, [vA, pA, roomB, tA],
    )).toMatch(/fk_reservations_room_same_property/);
    expect(await refused(
      `INSERT INTO reservations (vendor_id, property_id, room_id, room_type_id, reference, status, check_in, check_out, adults, guest_name)
       VALUES ($1, $2, $3, $4, 'F-3', 'confirmed', '2031-01-01', '2031-01-02', 1, 'X')`, [vA, pA, roomA, tA2],
    )).toMatch(/fk_reservations_room_type_same_property/);
  });

  it('isolates vendors, and the app role can neither delete a booking nor rewrite its history', async () => {
    await book({ vendor: vB, prop: pB, room: roomB, type: tB, inn: '2030-03-10', out: '2030-03-14' });
    const [{ id: res }] = await sql(`SELECT id FROM reservations WHERE room_id = $1 LIMIT 1`, [roomA]);
    await sql(`INSERT INTO reservation_events (vendor_id, reservation_id, to_status) VALUES ($1, $2, 'confirmed')`, [vA, res]);
    await asApp(vA);
    const [mine] = await sql(`SELECT count(*)::int AS n, bool_and(vendor_id = $1) AS own FROM reservations`, [vA]);
    expect(mine.own).toBe(true);
    expect(mine.n).toBeGreaterThan(0);
    expect(await refused(`DELETE FROM reservations WHERE id = $1`, [res])).toMatch(/permission denied/);
    expect(await refused(`UPDATE reservation_events SET note = 'edited'`)).toMatch(/permission denied/);
    expect(await refused(`DELETE FROM reservation_events`)).toMatch(/permission denied/);
    await asApp(null);
    const [none] = await sql(`SELECT count(*)::int AS n FROM reservations`);
    expect(none.n).toBe(0);
  });

  it('RLS is enabled and forced on both tables', async () => {
    const rows = await sql(`
      SELECT c.relname AS t, c.relrowsecurity AS rls, c.relforcerowsecurity AS force,
             (SELECT count(*)::int FROM pg_policies p WHERE p.tablename = c.relname) AS policies
        FROM pg_class c WHERE c.relname IN ('reservation_events','reservations') ORDER BY 1`);
    expect(rows).toEqual([
      { t: 'reservation_events', rls: true, force: true, policies: 1 },
      { t: 'reservations', rls: true, force: true, policies: 1 },
    ]);
  });

  it('expire_holds releases lapsed holds for every vendor, logs them, and frees the room', async () => {
    const lapsed = await book({ status: 'hold', inn: '2030-04-01', out: '2030-04-03', hold: '2000-01-01' });
    const live = await book({ status: 'hold', inn: '2030-04-05', out: '2030-04-07', hold: '2099-01-01' });
    // The app role may call it, with no vendor set, as the worker does.
    await asApp(null);
    const [{ n }] = await sql(`SELECT expire_holds() AS n`);
    expect(n).toBeGreaterThanOrEqual(1);
    await asOwner();
    const rows = await sql(`SELECT id, status, cancellation_reason AS reason FROM reservations WHERE id = ANY($1) ORDER BY check_in`, [[lapsed, live]]);
    expect(rows).toEqual([
      { id: lapsed, status: 'cancelled', reason: 'Hold expired' },
      { id: live, status: 'hold', reason: null },
    ]);
    const [ev] = await sql(`SELECT from_status, to_status, note FROM reservation_events WHERE reservation_id = $1`, [lapsed]);
    expect(ev).toEqual({ from_status: 'hold', to_status: 'cancelled', note: 'Hold expired' });
    await book({ inn: '2030-04-01', out: '2030-04-03' });
  });

  describe('two requests racing for the same nights', () => {
    let c1: QueryRunner;
    let c2: QueryRunner;
    let fx: { vendor: string; prop: string; type: string; room: string };

    beforeAll(async () => {
      const setup = ds.createQueryRunner();
      await setup.connect();
      const suffix = Math.random().toString(36).slice(2, 8);
      const [{ id: vendor }] = await setup.query(`INSERT INTO vendors (name) VALUES ($1) RETURNING id`, [`Race ${suffix}`]);
      const [{ id: prop }] = await setup.query(`INSERT INTO properties (vendor_id, name) VALUES ($1, 'Race') RETURNING id`, [vendor]);
      const [{ id: type }] = await setup.query(
        `INSERT INTO room_types (vendor_id, property_id, name, max_occupancy, bed_configuration) VALUES ($1, $2, 'T', 2, '[]') RETURNING id`, [vendor, prop]);
      const [{ id: room }] = await setup.query(`INSERT INTO rooms (vendor_id, property_id, room_type_id, name) VALUES ($1, $2, $3, 'R') RETURNING id`, [vendor, prop, type]);
      await setup.release();
      fx = { vendor, prop, type, room };
      c1 = ds.createQueryRunner();
      c2 = ds.createQueryRunner();
      await c1.connect();
      await c2.connect();
    });

    afterAll(async () => {
      for (const c of [c1, c2]) {
        if (c?.isTransactionActive) await c.rollbackTransaction();
        await c?.release();
      }
      if (fx) {
        for (const t of ['reservation_events', 'reservations', 'rooms', 'room_types', 'properties']) {
          await ds.query(`DELETE FROM ${t} WHERE vendor_id = $1`, [fx.vendor]);
        }
        await ds.query(`DELETE FROM vendors WHERE id = $1`, [fx.vendor]);
      }
    });

    it('lets exactly one of them commit, as the app role', async () => {
      const insert = (c: QueryRunner, ref: string, inn: string, out: string) =>
        c.query(
          `INSERT INTO reservations (vendor_id, property_id, room_id, room_type_id, reference, status, check_in, check_out, adults, guest_name)
           VALUES ($1, $2, $3, $4, $5, 'confirmed', $6, $7, 2, $5)`,
          [fx.vendor, fx.prop, fx.room, fx.type, ref, inn, out],
        );
      for (const c of [c1, c2]) {
        await c.startTransaction();
        await c.query(`SET LOCAL ROLE suave_app`);
        await c.query(`SELECT set_config('app.current_vendor_id', $1, true)`, [fx.vendor]);
      }
      // Both "checked" and saw a free room; neither has committed.
      for (const c of [c1, c2]) {
        const [{ n }] = await c.query(`SELECT count(*)::int AS n FROM reservations WHERE room_id = $1`, [fx.room]);
        expect(n).toBe(0);
      }
      await insert(c1, 'RACE-1', '2030-06-01', '2030-06-05');
      // The second insert waits on the first transaction's uncommitted row…
      const second = insert(c2, 'RACE-2', '2030-06-03', '2030-06-07').then(() => 'committed?', (e: any) => e?.code ?? String(e));
      await new Promise((r) => setTimeout(r, 300));
      await c1.commitTransaction();
      // …and is refused the moment the first commits.
      expect(await second).toBe('23P01');
      await c2.rollbackTransaction();
      const rows = await ds.query(`SELECT reference FROM reservations WHERE room_id = $1`, [fx.room]);
      expect(rows).toEqual([{ reference: 'RACE-1' }]);
    });
  });
});
