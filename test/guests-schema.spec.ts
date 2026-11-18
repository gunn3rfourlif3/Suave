import 'reflect-metadata';
import { DataSource, QueryRunner } from 'typeorm';

/**
 * Guests at the database level: tenant isolation, the consent check that
 * keeps special personal information out without a recorded consent, the
 * append-only consent log, occasion dates, and foreign keys that cannot reach
 * across vendors. One transaction, rolled back (pattern: reservations-schema).
 */
const run = process.env.DB_AVAILABLE === '1' ? describe : describe.skip;
const URL = () => process.env.DATABASE_URL ?? 'postgres://suave:suave@localhost:5434/suave';

run('guests schema (database)', () => {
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

  let vA: string, vB: string, gA: string, gB: string, pA: string, tA: string, roomA: string;

  beforeAll(async () => {
    ds = new DataSource({ type: 'postgres', url: URL() });
    await ds.initialize();
    q = ds.createQueryRunner();
    await q.connect();
    const [mig] = await q.query(`SELECT to_regclass('public.guests') AS t`);
    if (!mig?.t) throw new Error('Run `npm run migration:run` first: the guests table is not there.');
    await q.startTransaction();
    [{ id: vA }] = await sql(`INSERT INTO vendors (name) VALUES ('Guests A') RETURNING id`);
    [{ id: vB }] = await sql(`INSERT INTO vendors (name) VALUES ('Guests B') RETURNING id`);
    [{ id: gA }] = await sql(`INSERT INTO guests (vendor_id, name, email) VALUES ($1, 'Thandi', 'thandi@a.test') RETURNING id`, [vA]);
    [{ id: gB }] = await sql(`INSERT INTO guests (vendor_id, name) VALUES ($1, 'Other house guest') RETURNING id`, [vB]);
    [{ id: pA }] = await sql(`INSERT INTO properties (vendor_id, name) VALUES ($1, 'A') RETURNING id`, [vA]);
    [{ id: tA }] = await sql(`INSERT INTO room_types (vendor_id, property_id, name, max_occupancy, bed_configuration)
                              VALUES ($1, $2, 'Suite', 2, '[{"type":"queen","count":1}]') RETURNING id`, [vA, pA]);
    [{ id: roomA }] = await sql(`INSERT INTO rooms (vendor_id, property_id, room_type_id, name) VALUES ($1, $2, $3, 'Protea') RETURNING id`, [vA, pA, tA]);
  });

  afterAll(async () => {
    if (q?.isTransactionActive) await q.rollbackTransaction();
    await q?.release();
    await ds?.destroy();
  });

  afterEach(async () => {
    if (q.isTransactionActive) await asOwner();
  });

  it('shows each vendor only its own guests, and nothing without a tenant', async () => {
    await asApp(vA);
    expect((await sql(`SELECT id FROM guests WHERE id = ANY($1)`, [[gA, gB]])).map((r) => r.id)).toEqual([gA]);
    expect(await refused(`INSERT INTO guests (vendor_id, name) VALUES ($1, 'Smuggled')`, [vB])).toMatch(/row-level security/);
    await asApp(null);
    expect(await sql(`SELECT id FROM guests WHERE id = ANY($1)`, [[gA, gB]])).toEqual([]);
  });

  it('refuses special personal information without a recorded consent, whoever writes it', async () => {
    expect(await refused(`UPDATE guests SET special = '{"__enc":1}'::jsonb WHERE id = $1`, [gA])).toMatch(/ck_guests_special_consent/);
    await sql(`UPDATE guests SET special = '{"__enc":1}'::jsonb, special_consent_at = now() WHERE id = $1`, [gA]);
    expect(await refused(`UPDATE guests SET special_consent_at = NULL WHERE id = $1`, [gA])).toMatch(/ck_guests_special_consent/);
  });

  it('keeps the identity document and its kind together, and emails lower case', async () => {
    expect(await refused(`UPDATE guests SET identity = '{"__enc":1}'::jsonb WHERE id = $1`, [gA])).toMatch(/ck_guests_identity_shape/);
    expect(await refused(`UPDATE guests SET email = 'Thandi@A.test' WHERE id = $1`, [gA])).toMatch(/guests_email_check/);
  });

  it('lets the app read and append consents but never rewrite or remove them', async () => {
    await asApp(vA);
    await sql(`INSERT INTO guest_consents (vendor_id, guest_id, purpose, granted, method, wording) VALUES ($1, $2, 'special_information', true, 'verbal', 'Yes')`, [vA, gA]);
    expect(await refused(`UPDATE guest_consents SET granted = false WHERE guest_id = $1`, [gA])).toMatch(/permission denied/);
    expect(await refused(`DELETE FROM guest_consents WHERE guest_id = $1`, [gA])).toMatch(/permission denied/);
    expect(await refused(`INSERT INTO guest_consents (vendor_id, guest_id, purpose, granted) VALUES ($1, $2, 'marketing', true)`, [vA, gA]))
      .toMatch(/ck_guest_consents_grant_has_method/);
  });

  it('does not let the app delete a guest profile', async () => {
    await asApp(vA);
    expect(await refused(`DELETE FROM guests WHERE id = $1`, [gA])).toMatch(/permission denied/);
  });

  it('accepts 29 February and refuses days that do not exist', async () => {
    await sql(`INSERT INTO guest_occasions (vendor_id, guest_id, kind, month, day) VALUES ($1, $2, 'birthday', 2, 29)`, [vA, gA]);
    for (const [m, d] of [[2, 30], [4, 31], [11, 31]]) {
      expect(await refused(`INSERT INTO guest_occasions (vendor_id, guest_id, kind, month, day) VALUES ($1, $2, 'birthday', $3, $4)`, [vA, gA, m, d]))
        .toMatch(/ck_guest_occasions_real_day/);
    }
  });

  it('cannot attach an occasion, consent or booking to another vendor\'s guest', async () => {
    expect(await refused(`INSERT INTO guest_occasions (vendor_id, guest_id, kind, month, day) VALUES ($1, $2, 'birthday', 1, 1)`, [vA, gB]))
      .toMatch(/fk_guest_occasions_guest/);
    expect(await refused(`INSERT INTO guest_consents (vendor_id, guest_id, purpose, granted) VALUES ($1, $2, 'marketing', false)`, [vA, gB]))
      .toMatch(/fk_guest_consents_guest/);
    expect(await refused(
      `INSERT INTO reservations (vendor_id, property_id, room_id, room_type_id, reference, status, check_in, check_out, adults, guest_name, guest_id)
       VALUES ($1, $2, $3, $4, 'G-X', 'confirmed', '2031-01-01', '2031-01-03', 2, 'X', $5)`, [vA, pA, roomA, tA, gB],
    )).toMatch(/fk_reservations_guest_same_vendor/);
    await sql(
      `INSERT INTO reservations (vendor_id, property_id, room_id, room_type_id, reference, status, check_in, check_out, adults, guest_name, guest_id)
       VALUES ($1, $2, $3, $4, 'G-OK', 'confirmed', '2031-01-01', '2031-01-03', 2, 'Thandi', $5)`, [vA, pA, roomA, tA, gA],
    );
  });

  it('grants suave_app exactly what the guests module needs', async () => {
    const rows = await sql(
      `SELECT table_name AS t, string_agg(privilege_type, ',' ORDER BY privilege_type) AS p
         FROM information_schema.role_table_grants
        WHERE grantee = 'suave_app' AND table_name IN ('guests','guest_occasions','guest_consents')
        GROUP BY table_name ORDER BY table_name`,
    );
    expect(rows).toEqual([
      { t: 'guest_consents', p: 'INSERT,SELECT' },
      { t: 'guest_occasions', p: 'DELETE,INSERT,SELECT,UPDATE' },
      { t: 'guests', p: 'INSERT,SELECT,UPDATE' },
    ]);
    const rls = await sql(
      `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
        WHERE relname IN ('guests','guest_occasions','guest_consents') ORDER BY relname`,
    );
    expect(rls.every((r) => r.relrowsecurity && r.relforcerowsecurity)).toBe(true);
  });
});
