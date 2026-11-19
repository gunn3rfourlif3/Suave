import 'reflect-metadata';
import { DataSource, QueryRunner } from 'typeorm';

/**
 * The folio tables' guarantees, proven against a real database in one
 * rolled-back transaction (pattern: reservations-schema): append-only
 * postings, a reversal at most once and on the same folio, a night charged
 * once, RLS and grants for suave_app, and revenue_recognition_due() finding
 * slept, uncharged nights and nothing else.
 */
const run = process.env.DB_AVAILABLE === '1' ? describe : describe.skip;
const URL = () => process.env.DATABASE_URL ?? 'postgres://suave:suave@localhost:5434/suave';

run('folio schema (database)', () => {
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

  let vA: string, vB: string, pA: string, pB: string, folioA: string, folioA2: string, folioB: string;
  let inHouse: string, upcoming: string, resB: string;
  let n = 0;
  const posting = async (folio: string, o: { kind?: string; night?: string | null; amount?: number; reverses?: string; vendor?: string } = {}) => {
    n += 1;
    const [{ id }] = await sql(
      `INSERT INTO folio_postings (vendor_id, folio_id, kind, description, night_date, amount_cents, reverses_id, ledger_transaction_id, method)
       VALUES ($1, $2, $3, 'Test', $4, $5, $6, gen_random_uuid(), $7) RETURNING id`,
      [o.vendor ?? vA, folio, o.kind ?? 'extra', o.night ?? null, o.amount ?? 1000, o.reverses ?? null,
        o.kind === 'payment' || o.kind === 'refund' ? 'cash' : null],
    );
    return id as string;
  };

  beforeAll(async () => {
    ds = new DataSource({ type: 'postgres', url: URL() });
    await ds.initialize();
    q = ds.createQueryRunner();
    await q.connect();
    const [mig] = await q.query(`SELECT to_regclass('public.folio_postings') AS t`);
    if (!mig?.t) throw new Error('Run `npm run migration:run` first: the folio_postings table is not there.');
    await q.startTransaction();
    [{ id: vA }] = await sql(`INSERT INTO vendors (name) VALUES ('Folio A') RETURNING id`);
    [{ id: vB }] = await sql(`INSERT INTO vendors (name) VALUES ('Folio B') RETURNING id`);
    const prop = async (v: string) => (await sql(`INSERT INTO properties (vendor_id, name) VALUES ($1, 'P') RETURNING id`, [v]))[0].id;
    pA = await prop(vA); pB = await prop(vB);
    const room = async (v: string, p: string) => {
      const [{ id: t }] = await sql(`INSERT INTO room_types (vendor_id, property_id, name, max_occupancy, bed_configuration)
                                     VALUES ($1, $2, 'Suite', 2, '[{"type":"queen","count":1}]') RETURNING id`, [v, p]);
      const [{ id: r }] = await sql(`INSERT INTO rooms (vendor_id, property_id, room_type_id, name) VALUES ($1, $2, $3, 'R') RETURNING id`, [v, p, t]);
      return { t, r };
    };
    const a = await room(vA, pA), b = await room(vB, pB);
    const res = async (v: string, p: string, x: { t: string; r: string }, status: string, inn: string, out: string) =>
      (await sql(`INSERT INTO reservations (vendor_id, property_id, room_id, room_type_id, reference, status, check_in, check_out, adults, guest_name, total_cents)
                  VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8::date, 2, 'G', 30000) RETURNING id`,
        [v, p, x.r, x.t, `F-${++n}`, status, inn, out]))[0].id;
    // Dates relative to today in Johannesburg, the default property timezone.
    const [{ today }] = await sql(`SELECT (now() AT TIME ZONE 'Africa/Johannesburg')::date::text AS today`);
    const day = (k: number) => new Date(Date.parse(today) + k * 86_400_000).toISOString().slice(0, 10);
    inHouse = await res(vA, pA, a, 'checked_in', day(-2), day(1));
    upcoming = await res(vA, pA, a, 'confirmed', day(10), day(12));
    resB = await res(vB, pB, b, 'checked_in', day(-1), day(2));
    const folio = async (v: string, p: string, r: string) =>
      (await sql(`INSERT INTO folios (vendor_id, property_id, reservation_id) VALUES ($1, $2, $3) RETURNING id`, [v, p, r]))[0].id;
    folioA = await folio(vA, pA, inHouse); folioA2 = await folio(vA, pA, upcoming); folioB = await folio(vB, pB, resB);
  });

  afterAll(async () => {
    if (q?.isTransactionActive) await q.rollbackTransaction();
    await q?.release();
    await ds?.destroy();
  });

  afterEach(async () => {
    if (q.isTransactionActive) await asOwner();
  });

  it('postings are append-only, even for the owner role', async () => {
    const id = await posting(folioA);
    expect(await refused(`UPDATE folio_postings SET amount_cents = 1 WHERE id = $1`, [id])).toMatch(/FOLIO_IMMUTABLE/);
    expect(await refused(`DELETE FROM folio_postings WHERE id = $1`, [id])).toMatch(/FOLIO_IMMUTABLE/);
    expect(await refused(`TRUNCATE folio_postings`)).toMatch(/FOLIO_IMMUTABLE|cannot truncate/);
    await asApp(vA);
    expect(await refused(`UPDATE folio_postings SET amount_cents = 1 WHERE id = $1`, [id])).toMatch(/permission denied/);
    expect(await refused(`DELETE FROM folio_postings WHERE id = $1`, [id])).toMatch(/permission denied/);
  });

  it('a reversal names a posting on the same folio, once', async () => {
    const id = await posting(folioA);
    await posting(folioA, { kind: 'reversal', reverses: id });
    expect(await refused(
      `INSERT INTO folio_postings (vendor_id, folio_id, kind, description, amount_cents, reverses_id, ledger_transaction_id)
       VALUES ($1, $2, 'reversal', 'Again', 1000, $3, gen_random_uuid())`, [vA, folioA, id],
    )).toMatch(/uq_folio_postings_reversed_once/);
    const other = await posting(folioA2);
    expect(await refused(
      `INSERT INTO folio_postings (vendor_id, folio_id, kind, description, amount_cents, reverses_id, ledger_transaction_id)
       VALUES ($1, $2, 'reversal', 'Wrong folio', 1000, $3, gen_random_uuid())`, [vA, folioA, other],
    )).toMatch(/fk_folio_postings_reverses_same_folio/);
  });

  it('a night is charged once, and the shape of each kind is enforced', async () => {
    const [{ night }] = await sql(`SELECT check_in::text AS night FROM reservations WHERE id = $1`, [upcoming]);
    await posting(folioA2, { kind: 'room_night', night });
    expect(await refused(
      `INSERT INTO folio_postings (vendor_id, folio_id, kind, description, night_date, amount_cents, ledger_transaction_id)
       VALUES ($1, $2, 'room_night', 'Twice', $3, 1000, gen_random_uuid())`, [vA, folioA2, night],
    )).toMatch(/uq_folio_postings_night/);
    // A complimentary night is recorded at zero; nothing else may be zero.
    await posting(folioA2, { kind: 'room_night', night: '2099-01-01', amount: 0 });
    expect(await refused(`INSERT INTO folio_postings (vendor_id, folio_id, kind, description, amount_cents, ledger_transaction_id)
                          VALUES ($1, $2, 'extra', 'Free', 0, gen_random_uuid())`, [vA, folioA2])).toMatch(/ck_folio_postings_amount/);
    expect(await refused(`INSERT INTO folio_postings (vendor_id, folio_id, kind, description, amount_cents, ledger_transaction_id)
                          VALUES ($1, $2, 'room_night', 'No date', 10, gen_random_uuid())`, [vA, folioA2])).toMatch(/ck_folio_postings_night/);
    expect(await refused(`INSERT INTO folio_postings (vendor_id, folio_id, kind, description, amount_cents, ledger_transaction_id)
                          VALUES ($1, $2, 'payment', 'No method', 10, gen_random_uuid())`, [vA, folioA2])).toMatch(/ck_folio_postings_method/);
    expect(await refused(`INSERT INTO folio_postings (vendor_id, folio_id, kind, description, amount_cents, vat_cents, levy_cents, ledger_transaction_id)
                          VALUES ($1, $2, 'extra', 'Too much tax', 10, 8, 3, gen_random_uuid())`, [vA, folioA2])).toMatch(/ck_folio_postings_tax/);
    expect(await refused(`INSERT INTO folios (vendor_id, property_id, reservation_id) VALUES ($1, $2, $3)`, [vA, pA, inHouse]))
      .toMatch(/uq_folios_reservation/);
  });

  it('suave_app sees and writes only its own vendor’s folios', async () => {
    await asApp(vA);
    const ids = (await sql(`SELECT id FROM folios`)).map((r) => r.id).sort();
    expect(ids).toEqual([folioA, folioA2].sort());
    expect(await refused(
      `INSERT INTO folio_postings (vendor_id, folio_id, kind, description, amount_cents, ledger_transaction_id)
       VALUES ($1, $2, 'extra', 'Theirs', 10, gen_random_uuid())`, [vB, folioB],
    )).toMatch(/row-level security/);
    // Posting under my vendor id to their folio: the composite key refuses it beneath RLS.
    expect(await refused(
      `INSERT INTO folio_postings (vendor_id, folio_id, kind, description, amount_cents, ledger_transaction_id)
       VALUES ($1, $2, 'extra', 'Sneaky', 10, gen_random_uuid())`, [vA, folioB],
    )).toMatch(/fk_folio_postings_folio/);
    expect(await refused(`INSERT INTO folios (vendor_id, property_id, reservation_id) VALUES ($1, $2, $3)`, [vA, pB, resB]))
      .toMatch(/fk_folios/);
    await sql(`UPDATE folios SET updated_at = now() WHERE id = $1`, [folioA]);
    expect(await refused(`DELETE FROM folios WHERE id = $1`, [folioA])).toMatch(/permission denied/);
  });

  it('revenue_recognition_due() finds slept nights not yet charged, and only those', async () => {
    await asApp(null);
    const due = async () => (await sql(`SELECT * FROM revenue_recognition_due(10000)`)).map((r) => r.reservationId);
    let ids = await due();
    expect(ids).toEqual(expect.arrayContaining([inHouse, resB]));
    expect(ids).not.toContain(upcoming);
    await asOwner();
    const [{ a, b }] = await sql(`SELECT check_in::text AS a, (check_in + 1)::text AS b FROM reservations WHERE id = $1`, [inHouse]);
    await posting(folioA, { kind: 'room_night', night: a });
    await asApp(null);
    expect(await due()).toContain(inHouse); // one slept night still uncharged
    await asOwner();
    await posting(folioA, { kind: 'room_night', night: b });
    await asApp(null);
    ids = await due();
    expect(ids).not.toContain(inHouse); // tonight is not slept yet
    expect(ids).toContain(resB);
  });
});
