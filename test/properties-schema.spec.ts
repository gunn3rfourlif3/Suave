import 'reflect-metadata';
import { DataSource, QueryRunner } from 'typeorm';

/**
 * The PropertiesRooms migration's guarantees, against a real database, in one
 * rolled-back transaction (see initial-schema.spec.ts for the pattern).
 *
 * The API refuses these cases too; this proves the database refuses them on
 * its own, which is what keeps a future bug in the API from becoming a
 * cross-property or cross-tenant leak.
 */
const run = process.env.DB_AVAILABLE === '1' ? describe : describe.skip;

run('properties, room types and rooms schema (database)', () => {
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

  let vendorA: string;
  let vendorB: string;
  let propA1: string;
  let propA2: string;
  let propB: string;
  let typeA1: string;
  let typeA2: string;
  let typeB: string;
  const beds = JSON.stringify([{ type: 'queen', count: 1 }]);

  beforeAll(async () => {
    ds = new DataSource({ type: 'postgres', url: process.env.DATABASE_URL ?? 'postgres://suave:suave@localhost:5434/suave' });
    await ds.initialize();
    q = ds.createQueryRunner();
    await q.connect();
    const [mig] = await q.query(`SELECT to_regclass('public.rooms') AS t`);
    if (!mig?.t) throw new Error('Run `npm run migration:run` first: the rooms table is not there.');
    await q.startTransaction();
    [{ id: vendorA }] = await sql(`INSERT INTO vendors (name) VALUES ('Rooms A') RETURNING id`);
    [{ id: vendorB }] = await sql(`INSERT INTO vendors (name) VALUES ('Rooms B') RETURNING id`);
    [{ id: propA1 }] = await sql(`INSERT INTO properties (vendor_id, name) VALUES ($1, 'A One') RETURNING id`, [vendorA]);
    [{ id: propA2 }] = await sql(`INSERT INTO properties (vendor_id, name) VALUES ($1, 'A Two') RETURNING id`, [vendorA]);
    [{ id: propB }] = await sql(`INSERT INTO properties (vendor_id, name) VALUES ($1, 'B One') RETURNING id`, [vendorB]);
    const type = (v: string, p: string) =>
      sql(`INSERT INTO room_types (vendor_id, property_id, name, max_occupancy, bed_configuration)
           VALUES ($1, $2, 'Suite', 2, $3::jsonb) RETURNING id`, [v, p, beds]);
    [{ id: typeA1 }] = await type(vendorA, propA1);
    [{ id: typeA2 }] = await type(vendorA, propA2);
    [{ id: typeB }] = await type(vendorB, propB);
    await sql(`INSERT INTO rooms (vendor_id, property_id, room_type_id, name) VALUES ($1, $2, $3, 'One')`, [vendorA, propA1, typeA1]);
    await sql(`INSERT INTO rooms (vendor_id, property_id, room_type_id, name) VALUES ($1, $2, $3, 'One')`, [vendorB, propB, typeB]);
  });

  afterAll(async () => {
    if (q?.isTransactionActive) await q.rollbackTransaction();
    await q?.release();
    await ds?.destroy();
  });

  afterEach(async () => {
    if (q.isTransactionActive) await asOwner();
  });

  it('RLS is enabled and forced, with a tenant policy, on all three tables', async () => {
    const rows = await sql(`
      SELECT c.relname AS t, c.relrowsecurity AS rls, c.relforcerowsecurity AS force,
             (SELECT count(*)::int FROM pg_policies p WHERE p.tablename = c.relname) AS policies
        FROM pg_class c WHERE c.relname IN ('properties','room_types','rooms') ORDER BY 1`);
    expect(rows).toEqual([
      { t: 'properties', rls: true, force: true, policies: 1 },
      { t: 'room_types', rls: true, force: true, policies: 1 },
      { t: 'rooms', rls: true, force: true, policies: 1 },
    ]);
  });

  it('suave_app can read and write all three tables', async () => {
    const [r] = await sql(`
      SELECT bool_and(has_table_privilege('suave_app', t, 'SELECT,INSERT,UPDATE,DELETE')) AS ok
        FROM unnest(ARRAY['properties','room_types','rooms']) t`);
    expect(r.ok).toBe(true);
  });

  it('each vendor sees only its own inventory, and none without a vendor', async () => {
    await asApp(vendorA);
    const [a] = await sql(`SELECT (SELECT count(*)::int FROM properties) p, (SELECT count(*)::int FROM room_types) t, (SELECT count(*)::int FROM rooms) r`);
    expect(a).toEqual({ p: 2, t: 2, r: 1 });
    await asApp(null);
    const [none] = await sql(`SELECT (SELECT count(*)::int FROM properties) p, (SELECT count(*)::int FROM rooms) r`);
    expect(none).toEqual({ p: 0, r: 0 });
  });

  it('the app role cannot write a row into another vendor', async () => {
    await asApp(vendorA);
    expect(await refused(`INSERT INTO properties (vendor_id, name) VALUES ($1, 'Sneaky')`, [vendorB])).toMatch(/row-level security/);
    const res = await sql(`UPDATE rooms SET name = 'Renamed' WHERE property_id = $1`, [propB]);
    // UPDATE under RLS simply finds nothing to change.
    expect(res[1]).toBe(0);
  });

  it('a room type cannot belong to another vendor’s property, even for the owner role', async () => {
    expect(
      await refused(
        `INSERT INTO room_types (vendor_id, property_id, name, max_occupancy, bed_configuration) VALUES ($1, $2, 'X', 2, '[]')`,
        [vendorA, propB],
      ),
    ).toMatch(/fk_room_types_property_same_vendor/);
  });

  it('a room cannot use a room type from another property or another vendor', async () => {
    expect(
      await refused(`INSERT INTO rooms (vendor_id, property_id, room_type_id, name) VALUES ($1, $2, $3, 'Two')`, [vendorA, propA1, typeA2]),
    ).toMatch(/fk_rooms_type_same_property/);
    expect(
      await refused(`INSERT INTO rooms (vendor_id, property_id, room_type_id, name) VALUES ($1, $2, $3, 'Two')`, [vendorA, propA1, typeB]),
    ).toMatch(/fk_rooms_type_same_property/);
  });

  it('occupancy caps cannot exceed max occupancy', async () => {
    expect(
      await refused(
        `INSERT INTO room_types (vendor_id, property_id, name, max_occupancy, max_adults, bed_configuration) VALUES ($1, $2, 'Y', 2, 3, '[]')`,
        [vendorA, propA1],
      ),
    ).toMatch(/ck_room_types_adults_le_max/);
    expect(
      await refused(
        `INSERT INTO room_types (vendor_id, property_id, name, max_occupancy, bed_configuration) VALUES ($1, $2, 'Z', 2, '{}')`,
        [vendorA, propA1],
      ),
    ).toMatch(/check constraint/);
  });

  it('names are unique per property ignoring case and spaces, and a deleted name is free again', async () => {
    expect(
      await refused(`INSERT INTO rooms (vendor_id, property_id, room_type_id, name) VALUES ($1, $2, $3, ' one ')`, [vendorA, propA1, typeA1]),
    ).toMatch(/uq_rooms_property_name/);
    // The same name in a different property is fine.
    await sql(`INSERT INTO rooms (vendor_id, property_id, room_type_id, name) VALUES ($1, $2, $3, 'One')`, [vendorA, propA2, typeA2]);
    await sql(`UPDATE rooms SET deleted_at = now() WHERE property_id = $1 AND name = 'One'`, [propA1]);
    await sql(`INSERT INTO rooms (vendor_id, property_id, room_type_id, name) VALUES ($1, $2, $3, 'ONE')`, [vendorA, propA1, typeA1]);
    expect(await refused(`INSERT INTO properties (vendor_id, name) VALUES ($1, 'a one')`, [vendorA])).toMatch(/uq_properties_vendor_name/);
    // Another vendor may use the same property name.
    await sql(`INSERT INTO properties (vendor_id, name) VALUES ($1, 'A One')`, [vendorB]);
  });
});
