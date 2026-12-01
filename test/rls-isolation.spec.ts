import 'reflect-metadata';
import { DataSource, QueryRunner } from 'typeorm';
import { EXPECTED_COLUMN_UPDATES, EXPECTED_GRANTS, IGNORED_TABLES, PLATFORM_TABLES } from './support/expected-grants';

/**
 * Tenant isolation and grants, checked on every table of a migrated database
 * rather than one module at a time, so a table added later is covered the
 * day it exists (and fails here until expected-grants.ts names it).
 *
 * One transaction on the owner connection, rolled back at the end;
 * `SET LOCAL ROLE suave_app` plus the GUC the RLS interceptor sets makes each
 * read exactly what the API would see. Run it after `npm run seed` (CI does)
 * so most tables hold another vendor's rows to fail to see; the tables that
 * are empty are listed, not passed silently.
 */
const run = process.env.DB_AVAILABLE === '1' ? describe : describe.skip;

run('RLS isolation and grants (database)', () => {
  let ds: DataSource;
  let q: QueryRunner;
  const sql = <T = any>(text: string, params: unknown[] = []): Promise<T[]> => q.query(text, params);
  const asApp = async (vendorId: string | null) => {
    await sql(`SET LOCAL ROLE suave_app`);
    await sql(`SELECT set_config('app.current_vendor_id', $1, true)`, [vendorId ?? '']);
  };
  const asOwner = () => sql(`RESET ROLE`);
  const count = async (text: string, params: unknown[] = []) => Number((await sql(text, params))[0].n);

  let tables: string[] = [];
  let tenantTables: string[] = [];
  let stranger: string;

  beforeAll(async () => {
    ds = new DataSource({ type: 'postgres', url: process.env.DATABASE_URL ?? 'postgres://suave:suave@localhost:5434/suave' });
    await ds.initialize();
    q = ds.createQueryRunner();
    await q.connect();
    const [mig] = await q.query(`SELECT to_regprocedure('public.erase_guest_traces(uuid)') AS f`);
    if (!mig?.f) throw new Error('Run `npm run migration:run` first: the Day 16 migration is not there.');
    // One snapshot for the whole spec: e2e suites running alongside commit
    // rows, and a count taken as owner must match the same count as suave_app.
    await q.startTransaction('REPEATABLE READ');
    tables = (await sql<{ t: string }>(
      `SELECT c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r','p') ORDER BY 1`,
    )).map((r) => r.t).filter((t) => !IGNORED_TABLES.includes(t));
    tenantTables = (await sql<{ t: string }>(
      `SELECT table_name AS t FROM information_schema.columns
        WHERE table_schema = 'public' AND column_name = 'vendor_id' ORDER BY 1`,
    )).map((r) => r.t).filter((t) => !PLATFORM_TABLES.includes(t) && !IGNORED_TABLES.includes(t));
    // A vendor that owns nothing: whatever it can see is a leak.
    [{ id: stranger }] = await sql(`INSERT INTO vendors (name, slug) VALUES ('RLS stranger', 'rls-stranger-' || gen_random_uuid()) RETURNING id`);
  });

  afterAll(async () => {
    if (q?.isTransactionActive) await q.rollbackTransaction();
    await q?.release();
    await ds?.destroy();
  });

  afterEach(async () => {
    if (q.isTransactionActive) await asOwner();
  });

  it('suave_app is an ordinary role: no superuser, no RLS bypass, owns nothing', async () => {
    const [r] = await sql(`SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = 'suave_app'`);
    expect(r).toEqual({ rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false });
    // An owner is exempt from its table's policies unless FORCEd; owning nothing removes the question.
    expect(await count(`SELECT count(*) AS n FROM pg_class WHERE relowner = 'suave_app'::regrole`)).toBe(0);
  });

  it('every table is named in expected-grants.ts, and every name there is a table', () => {
    expect(tables).toEqual([...Object.keys(EXPECTED_GRANTS)].sort());
  });

  it('suave_app holds exactly the expected table privileges, and nothing like TRUNCATE', async () => {
    const rows = await sql<{ t: string; p: string }>(
      `SELECT table_name AS t, privilege_type AS p FROM information_schema.role_table_grants
        WHERE table_schema = 'public' AND grantee = 'suave_app' ORDER BY 1, 2`,
    );
    const got: Record<string, string[]> = Object.fromEntries(tables.map((t) => [t, [] as string[]]));
    for (const r of rows) (got[r.t] ??= []).push(r.p);
    const want = Object.fromEntries(Object.entries(EXPECTED_GRANTS).map(([t, p]) => [t, [...p].sort()]));
    expect(got).toEqual(want);
  });

  it('column-level UPDATE only where expected', async () => {
    const rows = await sql<{ t: string; c: string }>(
      `SELECT cp.table_name AS t, cp.column_name AS c FROM information_schema.column_privileges cp
        WHERE cp.table_schema = 'public' AND cp.grantee = 'suave_app' AND cp.privilege_type = 'UPDATE'
          AND NOT EXISTS (SELECT 1 FROM information_schema.role_table_grants g
                           WHERE g.table_schema = 'public' AND g.grantee = 'suave_app' AND g.table_name = cp.table_name
                             AND g.privilege_type = 'UPDATE')
        ORDER BY 1, 2`,
    );
    const got: Record<string, string[]> = {};
    for (const r of rows) (got[r.t] ??= []).push(r.c);
    expect(got).toEqual(EXPECTED_COLUMN_UPDATES);
  });

  it('PUBLIC holds no privilege on any table', async () => {
    expect(await sql(`SELECT table_name FROM information_schema.role_table_grants WHERE table_schema = 'public' AND grantee = 'PUBLIC'`)).toEqual([]);
  });

  it('every SECURITY DEFINER function pins search_path and is closed to PUBLIC', async () => {
    const open = await sql(
      `SELECT p.oid::regprocedure::text AS f,
              coalesce(array_to_string(p.proconfig, ','), '') LIKE '%search_path=%' AS pinned,
              (p.proacl IS NULL OR EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE')) AS public_exec,
              has_function_privilege('suave_app', p.oid, 'EXECUTE') AS app_exec
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.prosecdef ORDER BY 1`,
    );
    expect(open.length).toBeGreaterThan(20);
    expect(open.filter((f: any) => !f.pinned || f.public_exec || !f.app_exec)).toEqual([]);
  });

  it('every vendor-scoped table has RLS enabled and forced, with a vendor policy for reads and writes', async () => {
    expect(tenantTables.length).toBeGreaterThan(30);
    const rows = await sql(
      `SELECT c.relname AS t, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
              (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname
                 AND p.cmd = 'ALL' AND p.qual LIKE '%app.current_vendor_id%' AND p.with_check LIKE '%app.current_vendor_id%') AS policies,
              (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS all_policies
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = ANY($1) ORDER BY 1`,
      [[...tenantTables, 'vendors']],
    );
    const bad = rows.filter((r: any) => !r.enabled || !r.forced || r.policies !== 1 || r.all_policies !== 1);
    expect(bad).toEqual([]);
    expect(rows).toHaveLength(tenantTables.length + 1);
  });

  it('a vendor sees all of its own rows and none of anyone else\'s, on every tenant table', async () => {
    const empty: string[] = [];
    const wrong: string[] = [];
    for (const t of tenantTables) {
      await asOwner();
      const [top] = await sql(`SELECT vendor_id AS v, count(*)::int AS n FROM "${t}" GROUP BY 1 ORDER BY 2 DESC LIMIT 1`);
      const total = await count(`SELECT count(*)::int AS n FROM "${t}"`);
      if (!top) { empty.push(t); continue; }
      await asApp(top.v);
      const mine = await count(`SELECT count(*)::int AS n FROM "${t}"`);
      const others = await count(`SELECT count(*)::int AS n FROM "${t}" WHERE vendor_id <> $1`, [top.v]);
      if (mine !== top.n || others !== 0) wrong.push(`${t}: saw ${mine} of ${top.n} own rows and ${others} of ${total - top.n} others'`);
    }
    if (empty.length) console.warn(`RLS read check had no rows to test on: ${empty.join(', ')} (seed and run the e2e specs first)`);
    expect(wrong).toEqual([]);
    expect(empty.length).toBeLessThan(tenantTables.length);
  });

  it('with no vendor set, or a vendor that owns nothing, every tenant table reads empty', async () => {
    const leaks: string[] = [];
    for (const ctx of [null, stranger]) {
      await asApp(ctx);
      for (const t of tenantTables) {
        const n = await count(`SELECT count(*)::int AS n FROM "${t}"`);
        if (n) leaks.push(`${t} (${ctx ? 'stranger' : 'no vendor'}): ${n}`);
      }
      await asOwner();
    }
    expect(leaks).toEqual([]);
    await asApp(stranger);
    expect(await count(`SELECT count(*)::int AS n FROM vendors`)).toBe(1);
  });

  it('no tenant table accepts a row written into another vendor', async () => {
    await asOwner();
    const [{ id: victim }] = await sql(`SELECT id FROM vendors WHERE id <> $1 ORDER BY created_at LIMIT 1`, [stranger]);
    const accepted: string[] = [];
    for (const t of tenantTables.filter((x) => EXPECTED_GRANTS[x]?.includes('INSERT'))) {
      await asApp(stranger);
      await sql('SAVEPOINT cross_write');
      try {
        await sql(`INSERT INTO "${t}" (vendor_id) VALUES ($1)`, [victim]);
        accepted.push(`${t}: accepted`);
      } catch (e: any) {
        // RLS's WITH CHECK runs before NOT NULL and CHECK constraints, so the
        // refusal must be the policy's, not an incidental constraint's.
        if (e?.code !== '42501' || !/row-level security/.test(String(e?.message))) accepted.push(`${t}: refused for another reason (${e?.code} ${e?.message})`);
      }
      await sql('ROLLBACK TO SAVEPOINT cross_write');
      await asOwner();
    }
    expect(accepted).toEqual([]);
  });

  it('no tenant table lets a vendor move or touch another vendor\'s rows', async () => {
    const touched: string[] = [];
    for (const t of tenantTables.filter((x) => EXPECTED_GRANTS[x]?.includes('UPDATE'))) {
      await asApp(stranger);
      await sql('SAVEPOINT cross_update');
      const res = await q.query(`UPDATE "${t}" SET vendor_id = vendor_id`);
      const n = Array.isArray(res) && typeof res[1] === 'number' ? res[1] : 0;
      if (n) touched.push(`${t}: ${n}`);
      await sql('ROLLBACK TO SAVEPOINT cross_update');
      await asOwner();
    }
    expect(touched).toEqual([]);
  });
});
