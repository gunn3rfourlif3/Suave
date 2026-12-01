import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * iCal sync with Airbnb, Booking.com and anything else that speaks iCal.
 *
 * Export: every room has a secret `ical_token`; the calendar it names is
 * public (an OTA fetches it with no session), so the token is the only key.
 * It is long, random and rotatable, and the calendar it serves carries no
 * guest names.
 *
 * Import: `ical_feeds` are the OTA calendars Suave reads, one per room and
 * address; `ical_events` keeps what each feed said, by its UID, and what
 * Suave did about it: imported as a booking (`reservation_id`), refused as a
 * conflict with the booking in the way, recognised as an echo of Suave's own
 * export, dismissed by a person, or removed when the feed stopped listing it.
 * An imported booking is an ordinary reservation, so the EXCLUDE constraint
 * still makes a double booking impossible; a conflict is the record of the
 * constraint (or the pre-check) saying no.
 *
 * Tenant tables with RLS ENABLE + FORCE, policies and suave_app grants here.
 * Nothing is deleted: a feed is switched off, an event is marked removed.
 */
export class CalendarSync1764300000000 implements MigrationInterface {
  name = 'CalendarSync1764300000000';

  private readonly ctx = `NULLIF(current_setting('app.current_vendor_id', true), '')::uuid`;
  private readonly tables = ['ical_feeds', 'ical_events'];

  public async up(q: QueryRunner): Promise<void> {
    // 192 random bits: the export calendar's only protection.
    await q.query(`ALTER TABLE "rooms" ADD COLUMN "ical_token" text NOT NULL DEFAULT encode(gen_random_bytes(24), 'hex');`);
    await q.query(`CREATE UNIQUE INDEX "uq_rooms_ical_token" ON "rooms" ("ical_token");`);

    await q.query(`
      CREATE TABLE "ical_feeds" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "vendor_id" uuid NOT NULL REFERENCES "vendors"("id"),
        "property_id" uuid NOT NULL,
        "room_id" uuid NOT NULL,
        "source" text NOT NULL CHECK ("source" IN ('airbnb','booking_com','other')),
        "name" varchar CHECK ("name" IS NULL OR length("name") <= 80),
        -- The OTA's export address. It is itself a secret (anyone holding it
        -- reads the listing's calendar), so the API only ever shows it masked.
        "url" text NOT NULL CHECK ("url" ~ '^https?://' AND length("url") <= 2000),
        "enabled" boolean NOT NULL DEFAULT true,
        "last_attempt_at" timestamptz,
        "last_synced_at" timestamptz,
        "last_status" text CHECK ("last_status" IN ('ok','error')),
        "last_error" text,
        "last_event_count" int,
        "created_by" uuid REFERENCES "users"("id"),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "fk_ical_feeds_room_same_property"
          FOREIGN KEY ("room_id", "property_id", "vendor_id") REFERENCES "rooms" ("id", "property_id", "vendor_id")
      );`);
    await q.query(`CREATE UNIQUE INDEX "uq_ical_feeds_id_vendor" ON "ical_feeds" ("id", "vendor_id");`);
    await q.query(`CREATE UNIQUE INDEX "uq_ical_feeds_room_url" ON "ical_feeds" ("room_id", "url");`);
    await q.query(`CREATE INDEX "ix_ical_feeds_due" ON "ical_feeds" ("last_attempt_at" NULLS FIRST) WHERE "enabled";`);

    await q.query(`
      CREATE TABLE "ical_events" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "vendor_id" uuid NOT NULL REFERENCES "vendors"("id"),
        "feed_id" uuid NOT NULL,
        "uid" text NOT NULL CHECK (length("uid") <= 500),
        "check_in" date NOT NULL,
        "check_out" date NOT NULL,
        "summary" text,
        "kind" text NOT NULL CHECK ("kind" IN ('reservation','block')),
        "state" text NOT NULL CHECK ("state" IN ('booked','conflict','echo','dismissed','removed')),
        "reservation_id" uuid,
        -- The booking that was in the way when the event could not be imported.
        "conflict_reservation_id" uuid,
        "note" text,
        "first_seen_at" timestamptz NOT NULL DEFAULT now(),
        "last_seen_at" timestamptz NOT NULL DEFAULT now(),
        "resolved_at" timestamptz,
        "resolved_by" uuid REFERENCES "users"("id"),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "ck_ical_events_dates" CHECK ("check_out" > "check_in" AND "check_out" <= "check_in" + 366),
        CONSTRAINT "ck_ical_events_booked" CHECK ("state" <> 'booked' OR "reservation_id" IS NOT NULL),
        CONSTRAINT "fk_ical_events_feed_same_vendor"
          FOREIGN KEY ("feed_id", "vendor_id") REFERENCES "ical_feeds" ("id", "vendor_id"),
        CONSTRAINT "fk_ical_events_reservation_same_vendor"
          FOREIGN KEY ("reservation_id", "vendor_id") REFERENCES "reservations" ("id", "vendor_id"),
        CONSTRAINT "fk_ical_events_conflict_same_vendor"
          FOREIGN KEY ("conflict_reservation_id", "vendor_id") REFERENCES "reservations" ("id", "vendor_id")
      );`);
    // A feed's UID is its event's identity: the same event seen again updates its row.
    await q.query(`CREATE UNIQUE INDEX "uq_ical_events_feed_uid" ON "ical_events" ("feed_id", "uid");`);
    // One imported booking per event, and no event can claim another's booking.
    await q.query(`CREATE UNIQUE INDEX "uq_ical_events_reservation" ON "ical_events" ("reservation_id") WHERE "reservation_id" IS NOT NULL;`);
    await q.query(`CREATE INDEX "ix_ical_events_conflicts" ON "ical_events" ("vendor_id") WHERE "state" = 'conflict';`);

    for (const t of this.tables) {
      await q.query(`ALTER TABLE "${t}" ENABLE ROW LEVEL SECURITY;`);
      await q.query(`ALTER TABLE "${t}" FORCE ROW LEVEL SECURITY;`);
      await q.query(`
        CREATE POLICY "${t}_tenant_isolation" ON "${t}"
        USING ("vendor_id" = ${this.ctx}) WITH CHECK ("vendor_id" = ${this.ctx});`);
      // No DELETE: a feed is switched off and an event marked removed, so
      // what an OTA once said stays explainable next to the booking it made.
      await q.query(`GRANT SELECT, INSERT, UPDATE ON "${t}" TO suave_app;`);
    }

    // The export calendar is fetched with no session: the token finds the
    // room, and nothing but ids comes back, so knowing a token reveals only
    // that room's own calendar (read afterwards inside its vendor's RLS).
    await q.query(`
      CREATE FUNCTION ical_room_for_token(p_token text)
      RETURNS TABLE ("vendorId" uuid, "propertyId" uuid, "roomId" uuid)
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
        SELECT rm.vendor_id, rm.property_id, rm.id
          FROM rooms rm
          JOIN properties p ON p.id = rm.property_id AND p.deleted_at IS NULL
          JOIN vendors v ON v.id = rm.vendor_id AND v.status = 'active'
         WHERE rm.ical_token = p_token AND rm.deleted_at IS NULL AND length(p_token) >= 32
      $$;`);
    await q.query(`REVOKE ALL ON FUNCTION ical_room_for_token(text) FROM PUBLIC;`);
    await q.query(`GRANT EXECUTE ON FUNCTION ical_room_for_token(text) TO suave_app;`);

    // The sync worker has no tenant context: which feeds are due, ids only,
    // least recently tried first so one slow vendor cannot starve the rest.
    await q.query(`
      CREATE FUNCTION ical_feeds_due(p_every_minutes int, p_limit int)
      RETURNS TABLE ("vendorId" uuid, "feedId" uuid)
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
        SELECT f.vendor_id, f.id
          FROM ical_feeds f
          JOIN rooms rm ON rm.id = f.room_id AND rm.deleted_at IS NULL
          JOIN vendors v ON v.id = f.vendor_id AND v.status = 'active'
         WHERE f.enabled
           AND (f.last_attempt_at IS NULL OR f.last_attempt_at <= now() - make_interval(mins => p_every_minutes))
         ORDER BY f.last_attempt_at NULLS FIRST
         LIMIT p_limit
      $$;`);
    await q.query(`REVOKE ALL ON FUNCTION ical_feeds_due(int, int) FROM PUBLIC;`);
    await q.query(`GRANT EXECUTE ON FUNCTION ical_feeds_due(int, int) TO suave_app;`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP FUNCTION IF EXISTS ical_feeds_due(int, int);`);
    await q.query(`DROP FUNCTION IF EXISTS ical_room_for_token(text);`);
    await q.query(`DROP TABLE "ical_events";`);
    await q.query(`DROP TABLE "ical_feeds";`);
    await q.query(`DROP INDEX "uq_rooms_ical_token";`);
    await q.query(`ALTER TABLE "rooms" DROP COLUMN "ical_token";`);
  }
}
