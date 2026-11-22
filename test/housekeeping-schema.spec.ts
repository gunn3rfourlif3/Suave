import 'reflect-metadata';
import { DataSource, QueryRunner } from 'typeorm';

/**
 * The Housekeeping migration's guarantees, against a real database, in one
 * rolled-back transaction (see initial-schema.spec.ts for the pattern): RLS
 * and grants on the new tables, same-property and same-vendor keys, an
 * assignee who must work for the vendor, out-of-order fields that only make
 * sense together, append-only room history and one daily task per room.
 */
const run = process.env.DB_AVAILABLE === '1' ? describe : describe.skip;
const TABLES = ['housekeeping_tasks', 'maintenance_tickets', 'room_status_events'];

run('housekeeping schema (database)', () => {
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

  let vendorA: string; let vendorB: string;
  let propA1: string; let propA2: string; let propB: string;
  let roomA1: string; let roomA2: string; let roomB: string;
  let memberA: string; let outsider: string;

  beforeAll(async () => {
    ds = new DataSource({ type: 'postgres', url: process.env.DATABASE_URL ?? 'postgres://suave:suave@localhost:5434/suave' });
    await ds.initialize();
    q = ds.createQueryRunner();
    await q.connect();
    const [mig] = await q.query(`SELECT to_regclass('public.housekeeping_tasks') AS t`);
    if (!mig?.t) throw new Error('Run `npm run migration:run` first: the housekeeping_tasks table is not there.');
    await q.startTransaction();
    [{ id: vendorA }] = await sql(`INSERT INTO vendors (name) VALUES ('HK A') RETURNING id`);
    [{ id: vendorB }] = await sql(`INSERT INTO vendors (name) VALUES ('HK B') RETURNING id`);
    const prop = async (v: string, name: string) => (await sql(`INSERT INTO properties (vendor_id, name) VALUES ($1, $2) RETURNING id`, [v, name]))[0].id;
    propA1 = await prop(vendorA, 'A One'); propA2 = await prop(vendorA, 'A Two'); propB = await prop(vendorB, 'B One');
    const room = async (v: string, p: string) => {
      const [{ id: t }] = await sql(`INSERT INTO room_types (vendor_id, property_id, name, max_occupancy) VALUES ($1, $2, 'Suite', 2) RETURNING id`, [v, p]);
      return (await sql(`INSERT INTO rooms (vendor_id, property_id, room_type_id, name) VALUES ($1, $2, $3, 'One') RETURNING id`, [v, p, t]))[0].id;
    };
    roomA1 = await room(vendorA, propA1); roomA2 = await room(vendorA, propA2); roomB = await room(vendorB, propB);
    [{ id: memberA }] = await sql(`INSERT INTO users (name, email) VALUES ('Thandi', 'hk-a-${Date.now()}@schema.test') RETURNING id`);
    [{ id: outsider }] = await sql(`INSERT INTO users (name, email) VALUES ('Pieter', 'hk-b-${Date.now()}@schema.test') RETURNING id`);
    await sql(`INSERT INTO memberships (vendor_id, user_id, role) VALUES ($1, $2, 'housekeeping')`, [vendorA, memberA]);
    await sql(`INSERT INTO memberships (vendor_id, user_id, role) VALUES ($1, $2, 'housekeeping')`, [vendorB, outsider]);
  });

  afterAll(async () => {
    if (q?.isTransactionActive) await q.rollbackTransaction();
    await q?.release();
    await ds?.destroy();
  });

  afterEach(async () => {
    if (q.isTransactionActive) await asOwner();
  });

  it('RLS is enabled and forced, with a tenant policy, on the new tables', async () => {
    const rows = await sql(`
      SELECT c.relname AS t, c.relrowsecurity AS rls, c.relforcerowsecurity AS force,
             (SELECT count(*)::int FROM pg_policies p WHERE p.tablename = c.relname) AS policies
        FROM pg_class c WHERE c.relname = ANY($1) ORDER BY 1`, [TABLES]);
    expect(rows).toEqual(TABLES.map((t) => ({ t, rls: true, force: true, policies: 1 })));
  });

  it('grants suave_app what the service needs and no more', async () => {
    const [r] = await sql(`
      SELECT has_table_privilege('suave_app', 'housekeeping_tasks', 'SELECT,INSERT,UPDATE') AS tasks,
             has_table_privilege('suave_app', 'housekeeping_tasks', 'DELETE') AS tasks_delete,
             has_table_privilege('suave_app', 'maintenance_tickets', 'SELECT,INSERT,UPDATE') AS tickets,
             has_table_privilege('suave_app', 'maintenance_tickets', 'DELETE') AS tickets_delete,
             has_table_privilege('suave_app', 'room_status_events', 'SELECT,INSERT') AS events,
             has_table_privilege('suave_app', 'room_status_events', 'UPDATE') AS events_update,
             has_table_privilege('suave_app', 'room_status_events', 'DELETE') AS events_delete`);
    expect(r).toEqual({ tasks: true, tasks_delete: false, tickets: true, tickets_delete: false, events: true, events_update: false, events_delete: false });
  });

  it('rooms start clean, and out of order needs a reason and nothing else without it', async () => {
    const [r] = await sql(`SELECT hk_status FROM rooms WHERE id = $1`, [roomA1]);
    expect(r.hk_status).toBe('clean');
    expect(await refused(`UPDATE rooms SET hk_status = 'out_of_order' WHERE id = $1`, [roomA1])).toMatch(/ck_rooms_ooo_reason/);
    expect(await refused(`UPDATE rooms SET out_of_order_reason = 'Leak' WHERE id = $1`, [roomA1])).toMatch(/ck_rooms_ooo_reason/);
    expect(await refused(`UPDATE rooms SET out_of_order_until = '2027-01-01' WHERE id = $1`, [roomA1])).toMatch(/ck_rooms_ooo_fields/);
    expect(await refused(`UPDATE rooms SET hk_status = 'sparkling' WHERE id = $1`, [roomA1])).toMatch(/check constraint/);
  });

  it('a task or ticket cannot name a room in another property or vendor', async () => {
    expect(await refused(
      `INSERT INTO housekeeping_tasks (vendor_id, property_id, room_id, kind, due_date) VALUES ($1, $2, $3, 'turndown', current_date)`,
      [vendorA, propA1, roomA2],
    )).toMatch(/fk_tasks_room_same_property/);
    expect(await refused(
      `INSERT INTO maintenance_tickets (vendor_id, property_id, room_id, title) VALUES ($1, $2, $3, 'Leak')`, [vendorA, propA1, roomB],
    )).toMatch(/fk_tickets_room_same_property/);
    expect(await refused(
      `INSERT INTO maintenance_tickets (vendor_id, property_id, title) VALUES ($1, $2, 'Leak')`, [vendorA, propB],
    )).toMatch(/fk_tickets_property_same_vendor/);
  });

  it('work can only be assigned to someone with a membership at the vendor', async () => {
    await sql(`INSERT INTO housekeeping_tasks (vendor_id, property_id, room_id, kind, due_date, assigned_user_id)
               VALUES ($1, $2, $3, 'deep_clean', current_date, $4)`, [vendorA, propA1, roomA1, memberA]);
    expect(await refused(
      `INSERT INTO housekeeping_tasks (vendor_id, property_id, room_id, kind, due_date, assigned_user_id)
       VALUES ($1, $2, $3, 'deep_clean', current_date, $4)`, [vendorA, propA1, roomA1, outsider],
    )).toMatch(/fk_tasks_assignee_member/);
    expect(await refused(
      `INSERT INTO maintenance_tickets (vendor_id, property_id, title, assigned_user_id) VALUES ($1, $2, 'Gate', $3)`, [vendorA, propA1, outsider],
    )).toMatch(/fk_tickets_assignee_member/);
  });

  it('one live departure clean per room per day; a cancelled one frees the day', async () => {
    const add = () => sql(`INSERT INTO housekeeping_tasks (vendor_id, property_id, room_id, kind, due_date)
                           VALUES ($1, $2, $3, 'departure_clean', '2026-12-01') RETURNING id`, [vendorA, propA1, roomA1]);
    const [{ id }] = await add();
    expect(await refused(`INSERT INTO housekeeping_tasks (vendor_id, property_id, room_id, kind, due_date)
                          VALUES ($1, $2, $3, 'departure_clean', '2026-12-01')`, [vendorA, propA1, roomA1])).toMatch(/uq_tasks_room_kind_day/);
    await sql(`UPDATE housekeeping_tasks SET status = 'cancelled' WHERE id = $1`, [id]);
    await add();
    // Other work is not limited to one a day.
    for (let i = 0; i < 2; i++) {
      await sql(`INSERT INTO housekeeping_tasks (vendor_id, property_id, room_id, kind, due_date, note)
                 VALUES ($1, $2, $3, 'other', '2026-12-01', 'Replace bulb')`, [vendorA, propA1, roomA1]);
    }
  });

  it('a done task has its completion time, and "other" says what it is', async () => {
    expect(await refused(`INSERT INTO housekeeping_tasks (vendor_id, property_id, room_id, kind, status, due_date)
                          VALUES ($1, $2, $3, 'deep_clean', 'done', current_date)`, [vendorA, propA1, roomA1])).toMatch(/ck_tasks_done_at/);
    expect(await refused(`INSERT INTO housekeeping_tasks (vendor_id, property_id, room_id, kind, due_date)
                          VALUES ($1, $2, $3, 'other', current_date)`, [vendorA, propA1, roomA1])).toMatch(/ck_tasks_other_has_note/);
    expect(await refused(`INSERT INTO maintenance_tickets (vendor_id, property_id, title, takes_room_out_of_order)
                          VALUES ($1, $2, 'Gate', true)`, [vendorA, propA1])).toMatch(/ck_tickets_ooo_needs_room/);
    expect(await refused(`INSERT INTO maintenance_tickets (vendor_id, property_id, title, status)
                          VALUES ($1, $2, 'Gate', 'resolved')`, [vendorA, propA1])).toMatch(/ck_tickets_resolved_at/);
  });

  it('room history is append-only, even for the owner role', async () => {
    const [{ id }] = await sql(`INSERT INTO room_status_events (vendor_id, property_id, room_id, from_status, to_status)
                                VALUES ($1, $2, $3, 'clean', 'dirty') RETURNING id`, [vendorA, propA1, roomA1]);
    expect(await refused(`UPDATE room_status_events SET to_status = 'clean' WHERE id = $1`, [id])).toMatch(/ROOM_EVENTS_IMMUTABLE/);
    expect(await refused(`DELETE FROM room_status_events WHERE id = $1`, [id])).toMatch(/ROOM_EVENTS_IMMUTABLE/);
  });

  it('each vendor sees only its own housekeeping, and none without a vendor', async () => {
    await sql(`INSERT INTO maintenance_tickets (vendor_id, property_id, title) VALUES ($1, $2, 'B leak')`, [vendorB, propB]);
    await asApp(vendorA);
    const [a] = await sql(`SELECT (SELECT count(*)::int FROM maintenance_tickets WHERE title = 'B leak') b,
                                  (SELECT count(*)::int FROM housekeeping_tasks) >= 1 AS mine`);
    expect(a).toEqual({ b: 0, mine: true });
    expect(await refused(`INSERT INTO maintenance_tickets (vendor_id, property_id, title) VALUES ($1, $2, 'Sneaky')`, [vendorB, propB]))
      .toMatch(/row-level security/);
    await asApp(null);
    const [none] = await sql(`SELECT (SELECT count(*)::int FROM housekeeping_tasks) t, (SELECT count(*)::int FROM room_status_events) e`);
    expect(none).toEqual({ t: 0, e: 0 });
  });
});
