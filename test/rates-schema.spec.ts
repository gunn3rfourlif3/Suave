import 'reflect-metadata';
import { DataSource, QueryRunner } from 'typeorm';

/**
 * The Rates migration's guarantees against a real database, in one
 * rolled-back transaction (pattern: properties-schema.spec.ts). The API checks
 * these too; this proves the database refuses them on its own.
 */
const run = process.env.DB_AVAILABLE === '1' ? describe : describe.skip;
const TABLES = ['cancellation_policies', 'rate_plans', 'seasons', 'rate_prices'];

run('rates schema (database)', () => {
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

  let vA: string, vB: string, pA1: string, pA2: string, pB: string;
  let tA1: string, tA2: string, tB: string;
  let planA1: string, planB: string, seasonA1: string, seasonA2: string, policyA2: string;

  beforeAll(async () => {
    ds = new DataSource({ type: 'postgres', url: process.env.DATABASE_URL ?? 'postgres://suave:suave@localhost:5434/suave' });
    await ds.initialize();
    q = ds.createQueryRunner();
    await q.connect();
    const [mig] = await q.query(`SELECT to_regclass('public.rate_prices') AS t`);
    if (!mig?.t) throw new Error('Run `npm run migration:run` first: the rate_prices table is not there.');
    await q.startTransaction();
    [{ id: vA }] = await sql(`INSERT INTO vendors (name) VALUES ('Rates A') RETURNING id`);
    [{ id: vB }] = await sql(`INSERT INTO vendors (name) VALUES ('Rates B') RETURNING id`);
    const prop = async (v: string, n: string) => (await sql(`INSERT INTO properties (vendor_id, name) VALUES ($1, $2) RETURNING id`, [v, n]))[0].id;
    pA1 = await prop(vA, 'A One'); pA2 = await prop(vA, 'A Two'); pB = await prop(vB, 'B One');
    const type = async (v: string, p: string) =>
      (await sql(`INSERT INTO room_types (vendor_id, property_id, name, max_occupancy, bed_configuration)
                  VALUES ($1, $2, 'Suite', 2, '[{"type":"queen","count":1}]') RETURNING id`, [v, p]))[0].id;
    tA1 = await type(vA, pA1); tA2 = await type(vA, pA2); tB = await type(vB, pB);
    const plan = async (v: string, p: string) => (await sql(`INSERT INTO rate_plans (vendor_id, property_id, name) VALUES ($1, $2, 'Flexible') RETURNING id`, [v, p]))[0].id;
    planA1 = await plan(vA, pA1); planB = await plan(vB, pB);
    const season = async (v: string, p: string) =>
      (await sql(`INSERT INTO seasons (vendor_id, property_id, name, start_date, end_date) VALUES ($1, $2, 'Summer', '2026-12-01', '2027-02-28') RETURNING id`, [v, p]))[0].id;
    seasonA1 = await season(vA, pA1); seasonA2 = await season(vA, pA2);
    [{ id: policyA2 }] = await sql(`INSERT INTO cancellation_policies (vendor_id, property_id, name) VALUES ($1, $2, 'Strict') RETURNING id`, [vA, pA2]);
    await sql(`INSERT INTO rate_prices (vendor_id, property_id, rate_plan_id, room_type_id, nightly_cents) VALUES ($1, $2, $3, $4, 300000)`, [vA, pA1, planA1, tA1]);
    await sql(`INSERT INTO rate_prices (vendor_id, property_id, rate_plan_id, room_type_id, nightly_cents) VALUES ($1, $2, $3, $4, 300000)`, [vB, pB, planB, tB]);
  });

  afterAll(async () => {
    if (q?.isTransactionActive) await q.rollbackTransaction();
    await q?.release();
    await ds?.destroy();
  });

  afterEach(async () => {
    if (q.isTransactionActive) await asOwner();
  });

  it('RLS is enabled and forced, with a tenant policy, on every rates table', async () => {
    const rows = await sql(`
      SELECT c.relname AS t, c.relrowsecurity AS rls, c.relforcerowsecurity AS force,
             (SELECT count(*)::int FROM pg_policies p WHERE p.tablename = c.relname) AS policies
        FROM pg_class c WHERE c.relname = ANY($1) ORDER BY 1`, [TABLES]);
    expect(rows).toEqual([...TABLES].sort().map((t) => ({ t, rls: true, force: true, policies: 1 })));
  });

  it('suave_app can read and write every rates table', async () => {
    const [r] = await sql(`SELECT bool_and(has_table_privilege('suave_app', t, 'SELECT,INSERT,UPDATE,DELETE')) AS ok FROM unnest($1::text[]) t`, [TABLES]);
    expect(r.ok).toBe(true);
  });

  it('each vendor sees only its own rates, and none without a vendor', async () => {
    await asApp(vA);
    const [a] = await sql(`SELECT (SELECT count(*)::int FROM rate_plans) p, (SELECT count(*)::int FROM seasons) s, (SELECT count(*)::int FROM rate_prices) r`);
    expect(a).toEqual({ p: 1, s: 2, r: 1 });
    await asApp(null);
    const [none] = await sql(`SELECT (SELECT count(*)::int FROM rate_plans) p, (SELECT count(*)::int FROM rate_prices) r`);
    expect(none).toEqual({ p: 0, r: 0 });
    await asApp(vA);
    expect(await refused(`INSERT INTO rate_plans (vendor_id, property_id, name) VALUES ($1, $2, 'Sneaky')`, [vB, pB])).toMatch(/row-level security/);
  });

  it('a price cannot join a plan, room type or season of another property or vendor', async () => {
    const put = (prop: string, plan: string, type: string, season: string | null) =>
      refused(`INSERT INTO rate_prices (vendor_id, property_id, rate_plan_id, room_type_id, season_id, nightly_cents)
               VALUES ($1, $2, $3, $4, $5, 100)`, [vA, prop, plan, type, season]);
    expect(await put(pA1, planA1, tA2, null)).toMatch(/fk_rate_prices_room_type/);
    expect(await put(pA1, planA1, tB, null)).toMatch(/fk_rate_prices_room_type/);
    expect(await put(pA1, planA1, tA1, seasonA2)).toMatch(/fk_rate_prices_season/);
    expect(await put(pA2, planA1, tA2, null)).toMatch(/fk_rate_prices_plan/);
  });

  it('a rate plan cannot use another property’s cancellation policy', async () => {
    expect(await refused(`UPDATE rate_plans SET cancellation_policy_id = $1 WHERE id = $2`, [policyA2, planA1])).toMatch(/fk_rate_plans_policy_same_property/);
  });

  it('there is one base price and one price per season for each plan and room type', async () => {
    expect(
      await refused(`INSERT INTO rate_prices (vendor_id, property_id, rate_plan_id, room_type_id, nightly_cents) VALUES ($1, $2, $3, $4, 1)`, [vA, pA1, planA1, tA1]),
    ).toMatch(/uq_rate_prices_cell/);
    await sql(`INSERT INTO rate_prices (vendor_id, property_id, rate_plan_id, room_type_id, season_id, nightly_cents) VALUES ($1, $2, $3, $4, $5, 500000)`, [vA, pA1, planA1, tA1, seasonA1]);
    expect(
      await refused(`INSERT INTO rate_prices (vendor_id, property_id, rate_plan_id, room_type_id, season_id, nightly_cents) VALUES ($1, $2, $3, $4, $5, 1)`, [vA, pA1, planA1, tA1, seasonA1]),
    ).toMatch(/uq_rate_prices_cell/);
  });

  it('removing a season removes its prices and leaves the base price', async () => {
    await sql(`DELETE FROM seasons WHERE id = $1`, [seasonA1]);
    const rows = await sql(`SELECT season_id FROM rate_prices WHERE rate_plan_id = $1`, [planA1]);
    expect(rows).toEqual([{ season_id: null }]);
  });

  it('money, dates and stays are checked', async () => {
    expect(await refused(`UPDATE rate_prices SET nightly_cents = 0 WHERE rate_plan_id = $1`, [planA1])).toMatch(/check constraint/);
    expect(await refused(`INSERT INTO seasons (vendor_id, property_id, name, start_date, end_date) VALUES ($1, $2, 'Backwards', '2026-12-10', '2026-12-01')`, [vA, pA1]))
      .toMatch(/ck_seasons_dates/);
    expect(await refused(`INSERT INTO rate_plans (vendor_id, property_id, name, min_stay, max_stay) VALUES ($1, $2, 'Odd', 5, 3)`, [vA, pA1]))
      .toMatch(/ck_rate_plans_stay/);
    expect(await refused(`UPDATE properties SET tourism_levy_bps = 5000 WHERE id = $1`, [pA1])).toMatch(/check constraint/);
  });
});
