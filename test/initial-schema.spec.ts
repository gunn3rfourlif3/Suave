import 'reflect-metadata';
import { DataSource, QueryRunner } from 'typeorm';

/**
 * The initial migration's guarantees, checked against a real database.
 *
 * Everything runs in ONE transaction on the owner connection and is rolled
 * back, so the database is left exactly as found — which matters because the
 * ledger cannot be cleaned up any other way. `SET LOCAL ROLE suave_app` drops
 * to the runtime role inside that transaction, so RLS and grants apply exactly
 * as they do for the API.
 */
const run = process.env.DB_AVAILABLE === '1' ? describe : describe.skip;

run('initial schema (database)', () => {
  let ds: DataSource;
  let q: QueryRunner;
  const sql = <T = any>(text: string, params: unknown[] = []): Promise<T[]> => q.query(text, params);
  /** Become the runtime role, with the same GUC the RLS interceptor sets. */
  const asApp = async (vendorId: string | null) => {
    await sql(`SET LOCAL ROLE suave_app`);
    await sql(`SELECT set_config('app.current_vendor_id', $1, true)`, [vendorId ?? '']);
  };
  const asOwner = () => sql(`RESET ROLE`);
  /** Run a statement that must fail, inside a savepoint so the outer transaction survives. */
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
  let userA: string;

  beforeAll(async () => {
    ds = new DataSource({
      type: 'postgres',
      url: process.env.DATABASE_URL ?? 'postgres://suave:suave@localhost:5434/suave',
    });
    await ds.initialize();
    q = ds.createQueryRunner();
    await q.connect();
    const [mig] = await q.query(`SELECT to_regclass('public.ledger_entries') AS t`);
    if (!mig?.t) throw new Error('Run `npm run migration:run` first: the initial schema is not there.');
    await q.startTransaction();
    [{ id: vendorA }] = await sql(`INSERT INTO vendors (name, slug) VALUES ('Test A', 'test-a-' || gen_random_uuid()) RETURNING id`);
    [{ id: vendorB }] = await sql(`INSERT INTO vendors (name, slug) VALUES ('Test B', 'test-b-' || gen_random_uuid()) RETURNING id`);
    [{ id: userA }] = await sql(`INSERT INTO users (email) VALUES ('a-' || gen_random_uuid() || '@schema.test') RETURNING id`);
    await sql(`INSERT INTO memberships (vendor_id, user_id, role) VALUES ($1, $2, 'manager')`, [vendorA, userA]);
    await sql(`INSERT INTO accounts (vendor_id, code, name, type) VALUES ($1, '1000', 'Bank', 'asset'), ($1, '4000', 'Accommodation income', 'income')`, [vendorA]);
  });

  afterAll(async () => {
    if (q?.isTransactionActive) await q.rollbackTransaction();
    await q?.release();
    await ds?.destroy();
  });

  afterEach(async () => {
    if (q.isTransactionActive) await asOwner();
  });

  it('the app role cannot bypass RLS', async () => {
    const [r] = await sql(`SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = 'suave_app'`);
    expect(r).toEqual({ rolbypassrls: false, rolsuper: false });
  });

  it('every table is granted to suave_app, except platform_admins (functions only)', async () => {
    const rows = await sql<{ t: string; ok: boolean }>(`
      SELECT c.relname AS t, has_table_privilege('suave_app', c.oid, 'SELECT') AS ok
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> 'migrations'`);
    const missing = rows.filter((r) => !r.ok).map((r) => r.t).sort();
    expect(missing).toEqual(['platform_admins']);
  });

  it('every vendor_id table has RLS enabled AND forced', async () => {
    const rows = await sql<{ t: string; rls: boolean; force: boolean }>(`
      SELECT c.relname AS t, c.relrowsecurity AS rls, c.relforcerowsecurity AS force
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r'
         AND (EXISTS (SELECT 1 FROM information_schema.columns k
                       WHERE k.table_schema = 'public' AND k.table_name = c.relname AND k.column_name = 'vendor_id')
              OR c.relname = 'vendors')
         AND c.relname <> 'impersonation_events'`);
    expect(rows.length).toBeGreaterThanOrEqual(5);
    for (const r of rows) expect({ t: r.t, rls: r.rls, force: r.force }).toEqual({ t: r.t, rls: true, force: true });
  });

  it('with no vendor context the app role sees no tenant rows at all', async () => {
    await asApp(null);
    const [v] = await sql(`SELECT count(*)::int AS n FROM vendors`);
    const [m] = await sql(`SELECT count(*)::int AS n FROM memberships`);
    expect([v.n, m.n]).toEqual([0, 0]);
  });

  it('with a vendor context the app role sees only that vendor', async () => {
    await asApp(vendorA);
    const ids = (await sql(`SELECT id FROM vendors`)).map((r) => r.id);
    expect(ids).toEqual([vendorA]);
    const err = await refused(`INSERT INTO memberships (vendor_id, user_id, role) VALUES ($1, $2, 'manager')`, [vendorB, userA]);
    expect(err).toMatch(/row-level security/);
  });

  it('login lookup works for the app role before any vendor context exists', async () => {
    await asApp(null);
    const rows = await sql(`SELECT * FROM auth_memberships_for_user($1)`, [userA]);
    expect(rows).toEqual([{ vendor_id: vendorA, role: 'manager' }]);
  });

  it('platform readers return quoted camelCase columns', async () => {
    await asApp(null);
    const [row] = await sql(`SELECT * FROM platform_agency($1)`, [vendorA]);
    expect(Object.keys(row).sort()).toEqual(['customDomain', 'name', 'slug', 'status', 'vendorId']);
    expect(row.vendorId).toBe(vendorA);
  });

  describe('ledger', () => {
    let bank: string;
    let income: string;
    const post = (txn: string, account: string, debit: number, credit: number) =>
      sql(
        `INSERT INTO ledger_entries (vendor_id, transaction_id, account_id, debit_cents, credit_cents, posted_at)
         VALUES ($1, $2, $3, $4, $5, now())`,
        [vendorA, txn, account, debit, credit],
      );

    beforeAll(async () => {
      [{ id: bank }] = await sql(`SELECT id FROM accounts WHERE vendor_id = $1 AND code = '1000'`, [vendorA]);
      [{ id: income }] = await sql(`SELECT id FROM accounts WHERE vendor_id = $1 AND code = '4000'`, [vendorA]);
    });

    it('accepts a balanced transaction', async () => {
      await asApp(vendorA);
      const [{ t }] = await sql(`SELECT gen_random_uuid() AS t`);
      await post(t, bank, 150000, 0);
      await post(t, income, 0, 150000);
      // Fire the deferred balance check now rather than at COMMIT.
      await sql('SET CONSTRAINTS ALL IMMEDIATE');
      await sql('SET CONSTRAINTS ALL DEFERRED');
    });

    it('refuses an unbalanced transaction', async () => {
      await asApp(vendorA);
      await sql('SAVEPOINT unbalanced');
      const [{ t }] = await sql(`SELECT gen_random_uuid() AS t`);
      await post(t, bank, 150000, 0);
      await post(t, income, 0, 149999);
      const err = await sql('SET CONSTRAINTS ALL IMMEDIATE').then(() => '', (e) => String(e.message));
      await sql('ROLLBACK TO SAVEPOINT unbalanced');
      await sql('SET CONSTRAINTS ALL DEFERRED');
      expect(err).toMatch(/LEDGER_UNBALANCED/);
    });

    it('refuses a line with both or neither side set', async () => {
      await asApp(vendorA);
      const [{ t }] = await sql(`SELECT gen_random_uuid() AS t`);
      expect(await refused(
        `INSERT INTO ledger_entries (vendor_id, transaction_id, account_id, debit_cents, credit_cents, posted_at) VALUES ($1,$2,$3,0,0,now())`,
        [vendorA, t, bank],
      )).toMatch(/ck_ledger_one_side/);
    });

    it("refuses a line that posts to another property's account", async () => {
      await asOwner();
      const [{ id: foreign }] = await sql(
        `INSERT INTO accounts (vendor_id, code, name, type) VALUES ($1, '1000', 'Bank', 'asset') RETURNING id`,
        [vendorB],
      );
      await asApp(vendorA);
      const [{ t }] = await sql(`SELECT gen_random_uuid() AS t`);
      // The FK is checked beneath RLS, so only a composite key stops this.
      expect(await refused(
        `INSERT INTO ledger_entries (vendor_id, transaction_id, account_id, debit_cents, posted_at) VALUES ($1,$2,$3,100,now())`,
        [vendorA, t, foreign],
      )).toMatch(/fk_ledger_account_same_vendor/);
    });

    it('refuses UPDATE and DELETE, even for the owner role', async () => {
      await asOwner();
      expect(await refused(`UPDATE ledger_entries SET memo = 'edited' WHERE vendor_id = $1`, [vendorA])).toMatch(/LEDGER_IMMUTABLE/);
      expect(await refused(`DELETE FROM ledger_entries WHERE vendor_id = $1`, [vendorA])).toMatch(/LEDGER_IMMUTABLE/);
      await asApp(vendorA);
      // The app role is refused before the trigger: it was never granted the right.
      expect(await refused(`UPDATE ledger_entries SET memo = 'edited'`)).toMatch(/permission denied/);
    });
  });
});
