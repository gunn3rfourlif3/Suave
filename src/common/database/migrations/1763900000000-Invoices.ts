import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Checkout's paperwork: tax invoices, credit notes and a record of what was
 * emailed to whom.
 *
 * An issued invoice is never changed, like the ledger: a wrong one is
 * cancelled by a credit note that names it (at most once) and a new invoice
 * follows. Numbers run per property and per kind without gaps:
 * invoice_sequences is bumped in the same transaction as the document, so a
 * checkout that fails gives its number back.
 *
 * The property carries the supplier's details SARS wants on a tax invoice
 * (legal name, VAT number); without a VAT number the document is titled
 * "Invoice", not "Tax invoice".
 *
 * Tenant tables with RLS ENABLE + FORCE, policies and suave_app grants here.
 */
export class Invoices1763900000000 implements MigrationInterface {
  name = 'Invoices1763900000000';

  private readonly ctx = `NULLIF(current_setting('app.current_vendor_id', true), '')::uuid`;
  private readonly tables = ['invoice_sequences', 'invoices', 'document_deliveries'];

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE "properties"
        ADD COLUMN "legal_name" varchar,
        ADD COLUMN "vat_number" varchar CHECK ("vat_number" ~ '^4[0-9]{9}$'),
        ADD COLUMN "registration_number" varchar,
        ADD COLUMN "invoice_prefix" varchar CHECK ("invoice_prefix" ~ '^[A-Z0-9]{1,8}$');`);

    await q.query(`
      CREATE TABLE "invoice_sequences" (
        "vendor_id" uuid NOT NULL REFERENCES "vendors"("id"),
        "property_id" uuid NOT NULL,
        "kind" text NOT NULL CHECK ("kind" IN ('invoice','credit_note')),
        "last_seq" int NOT NULL CHECK ("last_seq" > 0),
        PRIMARY KEY ("property_id", "kind"),
        CONSTRAINT "fk_invoice_sequences_property"
          FOREIGN KEY ("property_id", "vendor_id") REFERENCES "properties" ("id", "vendor_id")
      );`);

    await q.query(`
      CREATE TABLE "invoices" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "vendor_id" uuid NOT NULL REFERENCES "vendors"("id"),
        "property_id" uuid NOT NULL,
        "folio_id" uuid NOT NULL,
        "reservation_id" uuid NOT NULL,
        "kind" text NOT NULL CHECK ("kind" IN ('invoice','credit_note')),
        "seq" int NOT NULL CHECK ("seq" > 0),
        "number" varchar NOT NULL,
        "credits_id" uuid,
        "issued_on" date NOT NULL,
        -- The whole document as issued (supplier, recipient, lines, totals), so a
        -- later change to the property's name or VAT number never rewrites it.
        "document" jsonb NOT NULL CHECK (jsonb_typeof("document") = 'object'),
        "total_cents" bigint NOT NULL CHECK ("total_cents" >= 0),
        "vat_cents" bigint NOT NULL CHECK ("vat_cents" >= 0),
        "levy_cents" bigint NOT NULL CHECK ("levy_cents" >= 0),
        "actor_user_id" uuid,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "ck_invoices_credit" CHECK (("kind" = 'credit_note') = ("credits_id" IS NOT NULL)),
        CONSTRAINT "fk_invoices_property" FOREIGN KEY ("property_id", "vendor_id") REFERENCES "properties" ("id", "vendor_id"),
        CONSTRAINT "fk_invoices_folio" FOREIGN KEY ("folio_id", "vendor_id") REFERENCES "folios" ("id", "vendor_id"),
        CONSTRAINT "fk_invoices_reservation" FOREIGN KEY ("reservation_id", "vendor_id") REFERENCES "reservations" ("id", "vendor_id")
      );`);
    await q.query(`CREATE UNIQUE INDEX "uq_invoices_seq" ON "invoices" ("property_id", "kind", "seq");`);
    await q.query(`CREATE UNIQUE INDEX "uq_invoices_number" ON "invoices" ("property_id", "number");`);
    await q.query(`CREATE UNIQUE INDEX "uq_invoices_key" ON "invoices" ("id", "folio_id", "vendor_id");`);
    await q.query(`CREATE UNIQUE INDEX "uq_invoices_id_vendor" ON "invoices" ("id", "vendor_id");`);
    // A credit note cancels an invoice on the same folio, and an invoice is cancelled once.
    await q.query(`
      ALTER TABLE "invoices" ADD CONSTRAINT "fk_invoices_credits_same_folio"
        FOREIGN KEY ("credits_id", "folio_id", "vendor_id") REFERENCES "invoices" ("id", "folio_id", "vendor_id");`);
    await q.query(`CREATE UNIQUE INDEX "uq_invoices_credited_once" ON "invoices" ("credits_id") WHERE "credits_id" IS NOT NULL;`);
    await q.query(`CREATE INDEX "ix_invoices_folio" ON "invoices" ("folio_id", "created_at");`);

    await q.query(`
      CREATE FUNCTION invoices_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'INVOICE_IMMUTABLE: an issued invoice is never changed; issue a credit note instead'
          USING ERRCODE = 'restrict_violation';
      END; $$;`);
    await q.query(`
      CREATE TRIGGER "invoices_no_update_delete" BEFORE UPDATE OR DELETE ON "invoices"
        FOR EACH ROW EXECUTE FUNCTION invoices_append_only();`);
    await q.query(`
      CREATE TRIGGER "invoices_no_truncate" BEFORE TRUNCATE ON "invoices"
        FOR EACH STATEMENT EXECUTE FUNCTION invoices_append_only();`);

    await q.query(`CREATE UNIQUE INDEX "uq_folio_postings_id_vendor" ON "folio_postings" ("id", "vendor_id");`);
    await q.query(`
      CREATE TABLE "document_deliveries" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "vendor_id" uuid NOT NULL REFERENCES "vendors"("id"),
        "invoice_id" uuid,
        "posting_id" uuid,
        "channel" text NOT NULL DEFAULT 'email' CHECK ("channel" IN ('email')),
        "recipient" varchar NOT NULL,
        -- "Accepted by the relay", not "read": a bounce arrives later, by mail.
        "accepted" boolean NOT NULL,
        "error" text,
        "actor_user_id" uuid,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "ck_document_deliveries_one" CHECK (("invoice_id" IS NULL) <> ("posting_id" IS NULL)),
        CONSTRAINT "fk_document_deliveries_invoice" FOREIGN KEY ("invoice_id", "vendor_id") REFERENCES "invoices" ("id", "vendor_id"),
        CONSTRAINT "fk_document_deliveries_posting" FOREIGN KEY ("posting_id", "vendor_id") REFERENCES "folio_postings" ("id", "vendor_id")
      );`);
    await q.query(`CREATE INDEX "ix_document_deliveries_invoice" ON "document_deliveries" ("invoice_id") WHERE "invoice_id" IS NOT NULL;`);
    await q.query(`CREATE INDEX "ix_document_deliveries_posting" ON "document_deliveries" ("posting_id") WHERE "posting_id" IS NOT NULL;`);

    for (const t of this.tables) {
      await q.query(`ALTER TABLE "${t}" ENABLE ROW LEVEL SECURITY;`);
      await q.query(`ALTER TABLE "${t}" FORCE ROW LEVEL SECURITY;`);
      await q.query(`
        CREATE POLICY "${t}_tenant_isolation" ON "${t}"
        USING ("vendor_id" = ${this.ctx}) WITH CHECK ("vendor_id" = ${this.ctx});`);
    }
    await q.query(`GRANT SELECT, INSERT, UPDATE ON "invoice_sequences" TO suave_app;`);
    await q.query(`GRANT SELECT, INSERT ON "invoices" TO suave_app;`);
    await q.query(`GRANT SELECT, INSERT ON "document_deliveries" TO suave_app;`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "document_deliveries";`);
    await q.query(`DROP INDEX IF EXISTS "uq_folio_postings_id_vendor";`);
    await q.query(`DROP TABLE "invoices";`);
    await q.query(`DROP FUNCTION IF EXISTS invoices_append_only();`);
    await q.query(`DROP TABLE "invoice_sequences";`);
    await q.query(`
      ALTER TABLE "properties"
        DROP COLUMN "invoice_prefix", DROP COLUMN "registration_number", DROP COLUMN "vat_number", DROP COLUMN "legal_name";`);
  }
}
