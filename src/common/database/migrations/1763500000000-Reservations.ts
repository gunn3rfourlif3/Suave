import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Reservations, and the constraint that makes a double booking impossible.
 *
 * `ex_reservations_no_double_booking` is Suave's equivalent of the ledger's
 * balance check: two holds, confirmed or checked-in stays can never share a
 * room on the same night, whatever the API, a race between two requests, an
 * iCal import or a hand-written UPDATE tries. Enquiries, cancellations,
 * no-shows and finished stays do not hold the room, so they sit outside it.
 *
 * `stay` is generated from check_in/check_out as a half-open range [in, out):
 * the departure day is not a night, so a guest leaving on the 12th and one
 * arriving on the 12th do not overlap.
 *
 * Tenant tables with RLS ENABLE + FORCE, policies and suave_app grants here.
 * reservation_events is an audit trail: suave_app may only read and append.
 */
export class Reservations1763500000000 implements MigrationInterface {
  name = 'Reservations1763500000000';

  private readonly ctx = `NULLIF(current_setting('app.current_vendor_id', true), '')::uuid`;
  private readonly tables = ['reservations', 'reservation_events'];

  public async up(q: QueryRunner): Promise<void> {
    // Lets a gist index compare room_id (a plain uuid) alongside the range.
    await q.query(`CREATE EXTENSION IF NOT EXISTS btree_gist;`);

    // So a reservation's room must belong to the property it is filed under.
    await q.query(`CREATE UNIQUE INDEX "uq_rooms_key" ON "rooms" ("id", "property_id", "vendor_id");`);

    await q.query(`
      CREATE TABLE "reservations" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "vendor_id" uuid NOT NULL REFERENCES "vendors"("id"),
        "property_id" uuid NOT NULL,
        "room_id" uuid NOT NULL,
        -- The type the stay was sold as; the room may be refitted to another type later.
        "room_type_id" uuid NOT NULL,
        "rate_plan_id" uuid,
        "reference" varchar NOT NULL,
        "status" text NOT NULL
          CHECK ("status" IN ('enquiry','hold','confirmed','checked_in','checked_out','cancelled','no_show')),
        "check_in" date NOT NULL,
        "check_out" date NOT NULL,
        "stay" daterange GENERATED ALWAYS AS (daterange("check_in", "check_out", '[)')) STORED,
        "adults" int NOT NULL CHECK ("adults" BETWEEN 1 AND 30),
        "children" int NOT NULL DEFAULT 0 CHECK ("children" BETWEEN 0 AND 30),
        "guest_name" varchar NOT NULL CHECK (btrim("guest_name") <> ''),
        "guest_email" varchar,
        "guest_phone" varchar,
        "notes" text,
        "source" text NOT NULL DEFAULT 'direct'
          CHECK ("source" IN ('direct','phone','email','walk_in','website','airbnb','booking_com','other')),
        -- VAT-inclusive, levy included: what the guest pays for the stay.
        "total_cents" bigint NOT NULL DEFAULT 0 CHECK ("total_cents" >= 0),
        -- The quote the stay was sold on, kept as sold: later rate changes never reprice it.
        "quote" jsonb,
        "hold_expires_at" timestamptz,
        "confirmed_at" timestamptz,
        "checked_in_at" timestamptz,
        "checked_out_at" timestamptz,
        "cancelled_at" timestamptz,
        "cancellation_reason" text,
        "created_by" uuid,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "ck_reservations_dates" CHECK ("check_out" > "check_in" AND "check_out" <= "check_in" + 366),
        CONSTRAINT "ck_reservations_hold_expiry" CHECK ("status" <> 'hold' OR "hold_expires_at" IS NOT NULL),
        CONSTRAINT "fk_reservations_property"
          FOREIGN KEY ("property_id", "vendor_id") REFERENCES "properties" ("id", "vendor_id"),
        CONSTRAINT "fk_reservations_room_same_property"
          FOREIGN KEY ("room_id", "property_id", "vendor_id") REFERENCES "rooms" ("id", "property_id", "vendor_id"),
        CONSTRAINT "fk_reservations_room_type_same_property"
          FOREIGN KEY ("room_type_id", "property_id", "vendor_id") REFERENCES "room_types" ("id", "property_id", "vendor_id"),
        CONSTRAINT "fk_reservations_rate_plan_same_property"
          FOREIGN KEY ("rate_plan_id", "property_id", "vendor_id") REFERENCES "rate_plans" ("id", "property_id", "vendor_id"),
        CONSTRAINT "ex_reservations_no_double_booking"
          EXCLUDE USING gist ("room_id" WITH =, "stay" WITH &&)
          WHERE ("status" IN ('hold','confirmed','checked_in'))
      );`);
    await q.query(`CREATE UNIQUE INDEX "uq_reservations_id_vendor" ON "reservations" ("id", "vendor_id");`);
    await q.query(`CREATE UNIQUE INDEX "uq_reservations_reference" ON "reservations" ("vendor_id", "reference");`);
    await q.query(`CREATE INDEX "ix_reservations_property_dates" ON "reservations" ("property_id", "check_in", "check_out");`);
    await q.query(`CREATE INDEX "ix_reservations_holds" ON "reservations" ("hold_expires_at") WHERE "status" = 'hold';`);

    await q.query(`
      CREATE TABLE "reservation_events" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "vendor_id" uuid NOT NULL REFERENCES "vendors"("id"),
        "reservation_id" uuid NOT NULL,
        "kind" text NOT NULL DEFAULT 'status' CHECK ("kind" IN ('status','change')),
        "from_status" text,
        "to_status" text,
        "actor_user_id" uuid,
        "note" text,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "fk_reservation_events_reservation"
          FOREIGN KEY ("reservation_id", "vendor_id") REFERENCES "reservations" ("id", "vendor_id")
      );`);
    await q.query(`CREATE INDEX "ix_reservation_events_reservation" ON "reservation_events" ("reservation_id", "created_at");`);

    for (const t of this.tables) {
      await q.query(`ALTER TABLE "${t}" ENABLE ROW LEVEL SECURITY;`);
      await q.query(`ALTER TABLE "${t}" FORCE ROW LEVEL SECURITY;`);
      await q.query(`
        CREATE POLICY "${t}_tenant_isolation" ON "${t}"
        USING ("vendor_id" = ${this.ctx}) WITH CHECK ("vendor_id" = ${this.ctx});`);
    }
    // No DELETE on reservations: a booking that should not exist is cancelled,
    // so its history and any money against it stay explainable.
    await q.query(`GRANT SELECT, INSERT, UPDATE ON "reservations" TO suave_app;`);
    await q.query(`GRANT SELECT, INSERT ON "reservation_events" TO suave_app;`);

    // The hold sweep runs from the worker with no tenant context, across every
    // vendor, so it goes through a SECURITY DEFINER function. It returns only a
    // count: an app-role caller learns nothing about other vendors' bookings.
    await q.query(`
      CREATE FUNCTION expire_holds() RETURNS int
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
      DECLARE n int;
      BEGIN
        WITH expired AS (
          UPDATE reservations r
             SET status = 'cancelled', cancelled_at = now(), cancellation_reason = 'Hold expired', updated_at = now()
           WHERE r.status = 'hold' AND r.hold_expires_at <= now()
          RETURNING r.id, r.vendor_id
        ), logged AS (
          INSERT INTO reservation_events (vendor_id, reservation_id, from_status, to_status, note)
          SELECT e.vendor_id, e.id, 'hold', 'cancelled', 'Hold expired' FROM expired e
          RETURNING 1
        )
        SELECT count(*)::int INTO n FROM logged;
        RETURN n;
      END $$;`);
    await q.query(`REVOKE ALL ON FUNCTION expire_holds() FROM PUBLIC;`);
    await q.query(`GRANT EXECUTE ON FUNCTION expire_holds() TO suave_app;`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP FUNCTION IF EXISTS expire_holds();`);
    await q.query(`DROP TABLE "reservation_events";`);
    await q.query(`DROP TABLE "reservations";`);
    await q.query(`DROP INDEX "uq_rooms_key";`);
  }
}
