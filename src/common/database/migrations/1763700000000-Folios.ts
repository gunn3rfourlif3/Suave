import { MigrationInterface, QueryRunner } from 'typeorm';
import { CHART } from '../../../modules/ledger/chart';

/**
 * Folios: one per reservation, holding every charge, payment, refund and
 * deposit against the stay. Each folio posting is written together with its
 * ledger transaction (ledger_entries.entity_ref = 'folio:<id>'), so the folio
 * a guest sees and the books an accountant sees are the same money.
 *
 * folio_postings is append-only like the ledger: a wrong charge is reversed by
 * a new posting that names it (reverses_id, at most once), never edited.
 *
 * Also: the chart of accounts for every existing vendor (new vendors get it
 * on their first posting), and revenue_recognition_due(), which the nightly
 * job uses to find slept nights not yet charged, across vendors.
 *
 * Tenant tables with RLS ENABLE + FORCE, policies and suave_app grants here.
 */
export class Folios1763700000000 implements MigrationInterface {
  name = 'Folios1763700000000';

  private readonly ctx = `NULLIF(current_setting('app.current_vendor_id', true), '')::uuid`;
  private readonly tables = ['folios', 'folio_postings'];

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "folios" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "vendor_id" uuid NOT NULL REFERENCES "vendors"("id"),
        "property_id" uuid NOT NULL,
        "reservation_id" uuid NOT NULL,
        "currency" char(3) NOT NULL DEFAULT 'ZAR',
        -- Settled at checkout (Day 11).
        "status" text NOT NULL DEFAULT 'open' CHECK ("status" IN ('open','settled')),
        "settled_at" timestamptz,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "fk_folios_property"
          FOREIGN KEY ("property_id", "vendor_id") REFERENCES "properties" ("id", "vendor_id"),
        CONSTRAINT "fk_folios_reservation"
          FOREIGN KEY ("reservation_id", "vendor_id") REFERENCES "reservations" ("id", "vendor_id")
      );`);
    // One folio per stay in v1; split billing (company pays the room, guest the bar) is later.
    await q.query(`CREATE UNIQUE INDEX "uq_folios_reservation" ON "folios" ("reservation_id");`);
    await q.query(`CREATE UNIQUE INDEX "uq_folios_id_vendor" ON "folios" ("id", "vendor_id");`);

    await q.query(`
      CREATE TABLE "folio_postings" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "vendor_id" uuid NOT NULL REFERENCES "vendors"("id"),
        "folio_id" uuid NOT NULL,
        "kind" text NOT NULL CHECK ("kind" IN ('room_night','room_charge','extra','payment','refund',
          'deposit_held','deposit_returned','deposit_forfeited','ota_commission','reversal')),
        "description" text NOT NULL CHECK (btrim("description") <> ''),
        "night_date" date,
        -- VAT and levy included; for a reversal, the amounts of the posting it undoes.
        "amount_cents" bigint NOT NULL,
        "vat_cents" bigint NOT NULL DEFAULT 0 CHECK ("vat_cents" >= 0),
        "levy_cents" bigint NOT NULL DEFAULT 0 CHECK ("levy_cents" >= 0),
        "method" text CHECK ("method" IN ('cash','eft','card','ota','other')),
        "external_ref" varchar,
        "reverses_id" uuid,
        "ledger_transaction_id" uuid NOT NULL,
        "actor_user_id" uuid,
        "posted_at" timestamptz NOT NULL DEFAULT now(),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        -- A night may be worth nothing (a complimentary night) and is still recorded,
        -- so the nightly job does not look for it again. Nothing else is ever zero.
        CONSTRAINT "ck_folio_postings_amount" CHECK ("amount_cents" > 0 OR ("kind" = 'room_night' AND "amount_cents" = 0)),
        CONSTRAINT "ck_folio_postings_tax" CHECK ("vat_cents" + "levy_cents" <= "amount_cents"),
        CONSTRAINT "ck_folio_postings_night" CHECK (("kind" = 'room_night') = ("night_date" IS NOT NULL)),
        CONSTRAINT "ck_folio_postings_reversal" CHECK (("kind" = 'reversal') = ("reverses_id" IS NOT NULL)),
        CONSTRAINT "ck_folio_postings_method" CHECK ("kind" NOT IN ('payment','refund') OR "method" IS NOT NULL),
        CONSTRAINT "fk_folio_postings_folio"
          FOREIGN KEY ("folio_id", "vendor_id") REFERENCES "folios" ("id", "vendor_id")
      );`);
    await q.query(`CREATE UNIQUE INDEX "uq_folio_postings_key" ON "folio_postings" ("id", "folio_id", "vendor_id");`);
    // A reversal undoes a posting on the same folio, and only once.
    await q.query(`
      ALTER TABLE "folio_postings" ADD CONSTRAINT "fk_folio_postings_reverses_same_folio"
        FOREIGN KEY ("reverses_id", "folio_id", "vendor_id") REFERENCES "folio_postings" ("id", "folio_id", "vendor_id");`);
    await q.query(`CREATE UNIQUE INDEX "uq_folio_postings_reversed_once" ON "folio_postings" ("reverses_id") WHERE "reverses_id" IS NOT NULL;`);
    // Each night is charged once, by whichever of the nightly job or the front
    // desk gets there first. A reversed night stays recorded and is not charged
    // again by the job; a corrected price goes on as an accommodation charge.
    await q.query(`CREATE UNIQUE INDEX "uq_folio_postings_night" ON "folio_postings" ("folio_id", "night_date") WHERE "kind" = 'room_night';`);
    await q.query(`CREATE INDEX "ix_folio_postings_folio" ON "folio_postings" ("folio_id", "posted_at");`);
    await q.query(`CREATE UNIQUE INDEX "uq_folio_postings_ledger_txn" ON "folio_postings" ("ledger_transaction_id");`);
    // The folio's ledger lines are found by entity_ref.
    await q.query(`CREATE INDEX "ix_ledger_entity_ref" ON "ledger_entries" ("entity_ref") WHERE "entity_ref" IS NOT NULL;`);

    await q.query(`
      CREATE FUNCTION folio_postings_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'FOLIO_IMMUTABLE: folio_postings is append-only; post a reversal instead'
          USING ERRCODE = 'restrict_violation';
      END; $$;`);
    await q.query(`
      CREATE TRIGGER "folio_postings_no_update_delete" BEFORE UPDATE OR DELETE ON "folio_postings"
        FOR EACH ROW EXECUTE FUNCTION folio_postings_append_only();`);
    await q.query(`
      CREATE TRIGGER "folio_postings_no_truncate" BEFORE TRUNCATE ON "folio_postings"
        FOR EACH STATEMENT EXECUTE FUNCTION folio_postings_append_only();`);

    for (const t of this.tables) {
      await q.query(`ALTER TABLE "${t}" ENABLE ROW LEVEL SECURITY;`);
      await q.query(`ALTER TABLE "${t}" FORCE ROW LEVEL SECURITY;`);
      await q.query(`
        CREATE POLICY "${t}_tenant_isolation" ON "${t}"
        USING ("vendor_id" = ${this.ctx}) WITH CHECK ("vendor_id" = ${this.ctx});`);
    }
    await q.query(`GRANT SELECT, INSERT, UPDATE ON "folios" TO suave_app;`);
    await q.query(`GRANT SELECT, INSERT ON "folio_postings" TO suave_app;`);

    // The chart for vendors that already exist. The migration role bypasses RLS.
    for (const a of Object.values(CHART)) {
      await q.query(
        `INSERT INTO accounts (vendor_id, code, name, type)
         SELECT v.id, $1, $2, $3 FROM vendors v
         ON CONFLICT ("vendor_id", "code") DO NOTHING`,
        [a.code, a.name, a.type],
      );
    }

    // Reservations with a slept night not yet charged, across vendors, for the
    // nightly job (a worker has no tenant context). "Slept" means the night's
    // date is before today in the property's own timezone. Only ids come out;
    // the job then charges each one inside that vendor's RLS context.
    await q.query(`
      CREATE FUNCTION revenue_recognition_due(p_limit int DEFAULT 500)
      RETURNS TABLE ("vendorId" uuid, "reservationId" uuid)
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
        SELECT r.vendor_id, r.id
          FROM reservations r JOIN properties p ON p.id = r.property_id
         WHERE r.status IN ('checked_in', 'checked_out')
           AND EXISTS (
             SELECT 1
               FROM generate_series(r.check_in::timestamp,
                                    (LEAST(r.check_out, (now() AT TIME ZONE p.timezone)::date) - 1)::timestamp,
                                    interval '1 day') AS d
              WHERE NOT EXISTS (
                SELECT 1 FROM folio_postings fp JOIN folios f ON f.id = fp.folio_id
                 WHERE f.reservation_id = r.id AND fp.kind = 'room_night' AND fp.night_date = d::date))
         ORDER BY r.check_in, r.id
         LIMIT p_limit
      $$;`);
    await q.query(`REVOKE ALL ON FUNCTION revenue_recognition_due(int) FROM PUBLIC;`);
    await q.query(`GRANT EXECUTE ON FUNCTION revenue_recognition_due(int) TO suave_app;`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP FUNCTION IF EXISTS revenue_recognition_due(int);`);
    await q.query(`DROP INDEX IF EXISTS "ix_ledger_entity_ref";`);
    await q.query(`DROP TABLE "folio_postings";`);
    await q.query(`DROP FUNCTION IF EXISTS folio_postings_append_only();`);
    await q.query(`DROP TABLE "folios";`);
    // The chart stays: ledger lines may already point at it.
  }
}
