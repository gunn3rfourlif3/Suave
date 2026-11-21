import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Card payments on a stay: deposits and balances taken through the gateway,
 * and pre-authorisations (a card guarantee, a damage hold) reserved on the
 * card and later captured or released.
 *
 * `payments` is the request and its current state; `payment_events` is the
 * append-only record of everything the gateway, the guest, the desk and the
 * jobs did to it. A gateway transaction is applied once (uq_payment_events_
 * applied), which is what makes a replayed or duplicated webhook harmless.
 * Money reaches the folio (and so the ledger) only when it moves: a sale
 * succeeding, a capture, a refund. An authorisation alone posts nothing.
 *
 * Also: the property's deposit share and damage-hold amount, and three
 * SECURITY DEFINER functions for callers with no tenant context (the guest's
 * payment page, the gateway's webhook, the release job).
 *
 * Tenant tables with RLS ENABLE + FORCE, policies and suave_app grants here.
 */
export class Payments1763800000000 implements MigrationInterface {
  name = 'Payments1763800000000';

  private readonly ctx = `NULLIF(current_setting('app.current_vendor_id', true), '')::uuid`;
  private readonly tables = ['payments', 'payment_events'];

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE "properties"
        ADD COLUMN "deposit_bps" int NOT NULL DEFAULT 0 CHECK ("deposit_bps" BETWEEN 0 AND 10000),
        ADD COLUMN "damage_hold_cents" bigint NOT NULL DEFAULT 0 CHECK ("damage_hold_cents" >= 0);`);

    await q.query(`
      CREATE TABLE "payments" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "vendor_id" uuid NOT NULL REFERENCES "vendors"("id"),
        "reservation_id" uuid NOT NULL,
        "purpose" text NOT NULL CHECK ("purpose" IN ('deposit','balance','guarantee','damage_hold')),
        "intent" text NOT NULL CHECK ("intent" IN ('sale','authorization')),
        "status" text NOT NULL DEFAULT 'pending'
          CHECK ("status" IN ('pending','authorized','paid','captured','voided','failed','expired','cancelled')),
        "provider" text NOT NULL CHECK ("provider" IN ('peach','dev')),
        "currency" char(3) NOT NULL DEFAULT 'ZAR',
        "amount_cents" bigint NOT NULL CHECK ("amount_cents" > 0),
        "captured_cents" bigint NOT NULL DEFAULT 0 CHECK ("captured_cents" >= 0),
        "refunded_cents" bigint NOT NULL DEFAULT 0 CHECK ("refunded_cents" >= 0),
        -- The gateway's id of the sale or authorisation, once the guest has paid.
        "provider_ref" varchar,
        "checkout_id" varchar,
        "checkout_expires_at" timestamptz,
        -- The guest's link. Kept in clear because the desk copies the link again
        -- later; it opens one payment page for one amount and nothing else.
        "pay_token" text NOT NULL,
        "link_expires_at" timestamptz NOT NULL,
        "authorized_at" timestamptz,
        "authorized_until" timestamptz,
        "completed_at" timestamptz,
        "failure_message" text,
        -- Approved, but the gateway's risk rules asked for a person to look.
        "review" boolean NOT NULL DEFAULT false,
        "note" text,
        "created_by" uuid,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "ck_payments_intent" CHECK (("purpose" IN ('guarantee','damage_hold')) = ("intent" = 'authorization')),
        CONSTRAINT "ck_payments_captured" CHECK ("captured_cents" <= "amount_cents" AND ("captured_cents" = 0 OR "status" = 'captured')),
        CONSTRAINT "ck_payments_refunded" CHECK ("refunded_cents" <= CASE "status" WHEN 'paid' THEN "amount_cents"
                                                                     WHEN 'captured' THEN "captured_cents" ELSE 0 END),
        CONSTRAINT "ck_payments_settled_ref" CHECK ("status" NOT IN ('authorized','paid','captured','voided') OR "provider_ref" IS NOT NULL),
        CONSTRAINT "fk_payments_reservation"
          FOREIGN KEY ("reservation_id", "vendor_id") REFERENCES "reservations" ("id", "vendor_id")
      );`);
    await q.query(`CREATE UNIQUE INDEX "uq_payments_id_vendor" ON "payments" ("id", "vendor_id");`);
    await q.query(`CREATE UNIQUE INDEX "uq_payments_token" ON "payments" ("pay_token");`);
    await q.query(`CREATE UNIQUE INDEX "uq_payments_provider_ref" ON "payments" ("provider", "provider_ref") WHERE "provider_ref" IS NOT NULL;`);
    await q.query(`CREATE INDEX "ix_payments_reservation" ON "payments" ("reservation_id", "created_at");`);
    // One live request of each kind per stay: two deposit links for one
    // booking is how a guest ends up paying twice.
    await q.query(`
      CREATE UNIQUE INDEX "uq_payments_open_purpose" ON "payments" ("reservation_id", "purpose")
        WHERE "status" IN ('pending','failed','authorized');`);

    await q.query(`
      CREATE TABLE "payment_events" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "vendor_id" uuid NOT NULL REFERENCES "vendors"("id"),
        "payment_id" uuid NOT NULL,
        "operation" text NOT NULL
          CHECK ("operation" IN ('request','sale','authorization','capture','void','refund','cancel','expire')),
        "outcome" text NOT NULL CHECK ("outcome" IN ('succeeded','failed','pending','recorded')),
        "provider_txn_id" varchar,
        "amount_cents" bigint CHECK ("amount_cents" IS NULL OR "amount_cents" >= 0),
        "code" varchar,
        "message" text,
        "source" text NOT NULL CHECK ("source" IN ('staff','guest','webhook','job')),
        "folio_posting_id" uuid,
        "actor_user_id" uuid,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "fk_payment_events_payment"
          FOREIGN KEY ("payment_id", "vendor_id") REFERENCES "payments" ("id", "vendor_id")
      );`);
    // A gateway transaction succeeds once: the synchronous answer and the
    // webhook for the same capture (or two deliveries of one webhook) cannot
    // both post money.
    await q.query(`
      CREATE UNIQUE INDEX "uq_payment_events_applied" ON "payment_events" ("payment_id", "operation", "provider_txn_id")
        WHERE "outcome" = 'succeeded' AND "provider_txn_id" IS NOT NULL;`);
    await q.query(`CREATE INDEX "ix_payment_events_payment" ON "payment_events" ("payment_id", "created_at");`);

    await q.query(`
      CREATE FUNCTION payment_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'PAYMENT_EVENTS_IMMUTABLE: payment_events is append-only'
          USING ERRCODE = 'restrict_violation';
      END; $$;`);
    await q.query(`
      CREATE TRIGGER "payment_events_no_update_delete" BEFORE UPDATE OR DELETE ON "payment_events"
        FOR EACH ROW EXECUTE FUNCTION payment_events_append_only();`);
    await q.query(`
      CREATE TRIGGER "payment_events_no_truncate" BEFORE TRUNCATE ON "payment_events"
        FOR EACH STATEMENT EXECUTE FUNCTION payment_events_append_only();`);

    for (const t of this.tables) {
      await q.query(`ALTER TABLE "${t}" ENABLE ROW LEVEL SECURITY;`);
      await q.query(`ALTER TABLE "${t}" FORCE ROW LEVEL SECURITY;`);
      await q.query(`
        CREATE POLICY "${t}_tenant_isolation" ON "${t}"
        USING ("vendor_id" = ${this.ctx}) WITH CHECK ("vendor_id" = ${this.ctx});`);
    }
    // No DELETE: a payment request is cancelled, never removed.
    await q.query(`GRANT SELECT, INSERT, UPDATE ON "payments" TO suave_app;`);
    await q.query(`GRANT SELECT, INSERT ON "payment_events" TO suave_app;`);

    // The guest's payment page arrives with a token and no tenant context.
    // Only ids come out; the page is then served inside that vendor's RLS.
    await q.query(`
      CREATE FUNCTION payment_by_token(p_token text)
      RETURNS TABLE ("vendorId" uuid, "paymentId" uuid)
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
        SELECT p.vendor_id, p.id FROM payments p WHERE p.pay_token = p_token AND length(p_token) >= 32
      $$;`);

    // A webhook names our payment id (the merchant reference) or, for a
    // follow-up, the gateway's id of the original payment.
    await q.query(`
      CREATE FUNCTION payment_for_event(p_provider text, p_payment_id uuid, p_ref text)
      RETURNS TABLE ("vendorId" uuid, "paymentId" uuid)
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
        SELECT p.vendor_id, p.id FROM payments p
         WHERE p.provider = p_provider
           AND ((p_payment_id IS NOT NULL AND p.id = p_payment_id)
             OR (p_payment_id IS NULL AND p_ref IS NOT NULL AND p.provider_ref = p_ref))
         LIMIT 1
      $$;`);

    // Links nobody used, and links for stays that no longer want paying,
    // closed across vendors; returns how many. The release job runs it.
    await q.query(`
      CREATE FUNCTION expire_payment_links() RETURNS int
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
      DECLARE n int;
      BEGIN
        WITH closed AS (
          UPDATE payments p
             SET status = CASE WHEN r.status IN ('cancelled','no_show') THEN 'cancelled' ELSE 'expired' END,
                 updated_at = now()
            FROM reservations r
           WHERE r.id = p.reservation_id AND p.status IN ('pending','failed')
             AND (p.link_expires_at <= now() OR r.status IN ('cancelled','no_show'))
          RETURNING p.id, p.vendor_id, p.status
        ), logged AS (
          INSERT INTO payment_events (vendor_id, payment_id, operation, outcome, message, source)
          SELECT c.vendor_id, c.id, CASE WHEN c.status = 'cancelled' THEN 'cancel' ELSE 'expire' END, 'recorded',
                 CASE WHEN c.status = 'cancelled' THEN 'The booking no longer takes payment' ELSE 'The link ran out unused' END, 'job'
            FROM closed c
          RETURNING 1
        )
        SELECT count(*)::int INTO n FROM logged;
        RETURN n;
      END; $$;`);

    // Card holds on bookings that lapsed without the guest confirming: the
    // guest never committed, so the hold goes back. A booking the desk
    // cancels is released by the desk (it may want to keep a guarantee to
    // charge a cancellation fee), so it is not listed here.
    await q.query(`
      CREATE FUNCTION authorizations_to_release(p_limit int DEFAULT 200)
      RETURNS TABLE ("vendorId" uuid, "paymentId" uuid)
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
        SELECT p.vendor_id, p.id FROM payments p JOIN reservations r ON r.id = p.reservation_id
         WHERE p.status = 'authorized' AND r.status = 'cancelled' AND r.cancellation_reason = 'Hold expired'
         ORDER BY p.created_at, p.id
         LIMIT p_limit
      $$;`);

    for (const f of ['payment_by_token(text)', 'payment_for_event(text, uuid, text)', 'expire_payment_links()', 'authorizations_to_release(int)']) {
      await q.query(`REVOKE ALL ON FUNCTION ${f} FROM PUBLIC;`);
      await q.query(`GRANT EXECUTE ON FUNCTION ${f} TO suave_app;`);
    }
  }

  public async down(q: QueryRunner): Promise<void> {
    for (const f of ['authorizations_to_release(int)', 'expire_payment_links()', 'payment_for_event(text, uuid, text)', 'payment_by_token(text)']) {
      await q.query(`DROP FUNCTION IF EXISTS ${f};`);
    }
    await q.query(`DROP TABLE "payment_events";`);
    await q.query(`DROP FUNCTION IF EXISTS payment_events_append_only();`);
    await q.query(`DROP TABLE "payments";`);
    await q.query(`ALTER TABLE "properties" DROP COLUMN "damage_hold_cents", DROP COLUMN "deposit_bps";`);
  }
}
