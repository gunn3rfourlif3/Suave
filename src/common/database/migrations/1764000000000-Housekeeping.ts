import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Housekeeping and maintenance: each room's status (dirty, clean, inspected,
 * out of order), the append-only history of who changed it, housekeeping
 * tasks and maintenance tickets.
 *
 * The status lives on the room because there is exactly one truth per room at
 * any moment and every screen (board, calendar, booking drawer) reads it;
 * room_status_events keeps the history the column cannot.
 *
 * An assignee is referenced through memberships (vendor_id, user_id), so the
 * database itself refuses to hand a task to someone who does not work for the
 * property's vendor. Rooms and reservations are referenced with vendor_id (and
 * property_id) for the same beneath-RLS reason as every other tenant key.
 */
export class Housekeeping1764000000000 implements MigrationInterface {
  name = 'Housekeeping1764000000000';

  private readonly ctx = `NULLIF(current_setting('app.current_vendor_id', true), '')::uuid`;
  private readonly tables = ['room_status_events', 'housekeeping_tasks', 'maintenance_tickets'];

  public async up(q: QueryRunner): Promise<void> {
    // Tasks, tickets and history name a room within one property through
    // uq_rooms_key (rooms id, property_id, vendor_id), from the Reservations migration.

    await q.query(`
      CREATE TABLE "maintenance_tickets" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "vendor_id" uuid NOT NULL REFERENCES "vendors"("id"),
        "property_id" uuid NOT NULL,
        "room_id" uuid,
        "title" varchar NOT NULL CHECK (btrim("title") <> '' AND length("title") <= 160),
        "description" text,
        "priority" text NOT NULL DEFAULT 'normal' CHECK ("priority" IN ('low','normal','urgent')),
        "status" text NOT NULL DEFAULT 'open' CHECK ("status" IN ('open','in_progress','waiting','resolved','cancelled')),
        "assigned_user_id" uuid,
        "takes_room_out_of_order" boolean NOT NULL DEFAULT false,
        "reported_by" uuid REFERENCES "users"("id"),
        "resolved_at" timestamptz,
        "resolved_by" uuid REFERENCES "users"("id"),
        "resolution_note" text,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "ck_tickets_resolved_at" CHECK (("status" = 'resolved') = ("resolved_at" IS NOT NULL)),
        CONSTRAINT "ck_tickets_ooo_needs_room" CHECK (NOT "takes_room_out_of_order" OR "room_id" IS NOT NULL),
        CONSTRAINT "fk_tickets_property_same_vendor"
          FOREIGN KEY ("property_id", "vendor_id") REFERENCES "properties" ("id", "vendor_id"),
        CONSTRAINT "fk_tickets_room_same_property"
          FOREIGN KEY ("room_id", "property_id", "vendor_id") REFERENCES "rooms" ("id", "property_id", "vendor_id"),
        CONSTRAINT "fk_tickets_assignee_member"
          FOREIGN KEY ("vendor_id", "assigned_user_id") REFERENCES "memberships" ("vendor_id", "user_id")
      );`);
    await q.query(`CREATE UNIQUE INDEX "uq_tickets_id_vendor" ON "maintenance_tickets" ("id", "vendor_id");`);
    await q.query(`CREATE INDEX "ix_tickets_property_open" ON "maintenance_tickets" ("property_id", "status", "priority");`);
    await q.query(`CREATE INDEX "ix_tickets_room" ON "maintenance_tickets" ("room_id") WHERE "room_id" IS NOT NULL;`);

    // Out of order carries its reason, and optionally the first night the room
    // is back (exclusive), so a booking for later can still be taken.
    // out_of_order_ticket_id remembers which ticket took the room out, so
    // resolving that ticket can put the room back.
    await q.query(`
      ALTER TABLE "rooms"
        ADD COLUMN "hk_status" text NOT NULL DEFAULT 'clean'
          CHECK ("hk_status" IN ('dirty','clean','inspected','out_of_order')),
        ADD COLUMN "hk_status_at" timestamptz NOT NULL DEFAULT now(),
        ADD COLUMN "hk_status_by" uuid REFERENCES "users"("id"),
        ADD COLUMN "out_of_order_reason" text,
        ADD COLUMN "out_of_order_until" date,
        ADD COLUMN "out_of_order_ticket_id" uuid,
        ADD CONSTRAINT "ck_rooms_ooo_reason"
          CHECK (("hk_status" = 'out_of_order') = ("out_of_order_reason" IS NOT NULL AND btrim("out_of_order_reason") <> '')),
        ADD CONSTRAINT "ck_rooms_ooo_fields"
          CHECK ("hk_status" = 'out_of_order' OR ("out_of_order_until" IS NULL AND "out_of_order_ticket_id" IS NULL)),
        ADD CONSTRAINT "fk_rooms_ooo_ticket_same_vendor"
          FOREIGN KEY ("out_of_order_ticket_id", "vendor_id") REFERENCES "maintenance_tickets" ("id", "vendor_id");`);

    await q.query(`
      CREATE TABLE "room_status_events" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "vendor_id" uuid NOT NULL REFERENCES "vendors"("id"),
        "property_id" uuid NOT NULL,
        "room_id" uuid NOT NULL,
        "from_status" text CHECK ("from_status" IN ('dirty','clean','inspected','out_of_order')),
        "to_status" text NOT NULL CHECK ("to_status" IN ('dirty','clean','inspected','out_of_order')),
        "reason" text,
        "ticket_id" uuid,
        "reservation_id" uuid,
        "actor_user_id" uuid REFERENCES "users"("id"),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "fk_room_events_room_same_property"
          FOREIGN KEY ("room_id", "property_id", "vendor_id") REFERENCES "rooms" ("id", "property_id", "vendor_id"),
        CONSTRAINT "fk_room_events_ticket_same_vendor"
          FOREIGN KEY ("ticket_id", "vendor_id") REFERENCES "maintenance_tickets" ("id", "vendor_id"),
        CONSTRAINT "fk_room_events_reservation_same_vendor"
          FOREIGN KEY ("reservation_id", "vendor_id") REFERENCES "reservations" ("id", "vendor_id")
      );`);
    await q.query(`CREATE INDEX "ix_room_events_room" ON "room_status_events" ("room_id", "created_at" DESC);`);
    await q.query(`
      CREATE FUNCTION room_status_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'ROOM_EVENTS_IMMUTABLE: room_status_events is append-only'
          USING ERRCODE = 'restrict_violation';
      END; $$;`);
    await q.query(`
      CREATE TRIGGER "room_status_events_no_update_delete" BEFORE UPDATE OR DELETE ON "room_status_events"
        FOR EACH ROW EXECUTE FUNCTION room_status_events_append_only();`);

    // One live departure clean, stayover or turndown per room per day, so a
    // checkout replayed (or a double tap on "Serviced") cannot pile up work.
    await q.query(`
      CREATE TABLE "housekeeping_tasks" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "vendor_id" uuid NOT NULL REFERENCES "vendors"("id"),
        "property_id" uuid NOT NULL,
        "room_id" uuid NOT NULL,
        "kind" text NOT NULL
          CHECK ("kind" IN ('departure_clean','stayover','turndown','inspection','deep_clean','other')),
        "status" text NOT NULL DEFAULT 'open' CHECK ("status" IN ('open','in_progress','done','cancelled')),
        "priority" text NOT NULL DEFAULT 'normal' CHECK ("priority" IN ('normal','high')),
        "due_date" date NOT NULL,
        "assigned_user_id" uuid,
        "reservation_id" uuid,
        "note" text,
        "created_by" uuid REFERENCES "users"("id"),
        "started_at" timestamptz,
        "completed_at" timestamptz,
        "completed_by" uuid REFERENCES "users"("id"),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "ck_tasks_done_at" CHECK (("status" = 'done') = ("completed_at" IS NOT NULL)),
        CONSTRAINT "ck_tasks_other_has_note" CHECK ("kind" <> 'other' OR btrim(coalesce("note", '')) <> ''),
        CONSTRAINT "fk_tasks_room_same_property"
          FOREIGN KEY ("room_id", "property_id", "vendor_id") REFERENCES "rooms" ("id", "property_id", "vendor_id"),
        CONSTRAINT "fk_tasks_assignee_member"
          FOREIGN KEY ("vendor_id", "assigned_user_id") REFERENCES "memberships" ("vendor_id", "user_id"),
        CONSTRAINT "fk_tasks_reservation_same_vendor"
          FOREIGN KEY ("reservation_id", "vendor_id") REFERENCES "reservations" ("id", "vendor_id")
      );`);
    await q.query(`
      CREATE UNIQUE INDEX "uq_tasks_room_kind_day" ON "housekeeping_tasks" ("room_id", "kind", "due_date")
        WHERE "status" <> 'cancelled' AND "kind" IN ('departure_clean','stayover','turndown');`);
    await q.query(`CREATE INDEX "ix_tasks_property_day" ON "housekeeping_tasks" ("property_id", "due_date", "status");`);

    for (const t of this.tables) {
      await q.query(`ALTER TABLE "${t}" ENABLE ROW LEVEL SECURITY;`);
      await q.query(`ALTER TABLE "${t}" FORCE ROW LEVEL SECURITY;`);
      await q.query(`
        CREATE POLICY "${t}_tenant_isolation" ON "${t}"
        USING ("vendor_id" = ${this.ctx}) WITH CHECK ("vendor_id" = ${this.ctx});`);
    }

    // Same migration as the tables. History is SELECT/INSERT only; tasks and
    // tickets are cancelled rather than deleted, so neither gets DELETE.
    await q.query(`GRANT SELECT, INSERT ON "room_status_events" TO suave_app;`);
    await q.query(`GRANT SELECT, INSERT, UPDATE ON "housekeeping_tasks", "maintenance_tickets" TO suave_app;`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "housekeeping_tasks";`);
    await q.query(`DROP TABLE "room_status_events";`);
    await q.query(`DROP FUNCTION IF EXISTS room_status_events_append_only();`);
    await q.query(`
      ALTER TABLE "rooms"
        DROP CONSTRAINT "fk_rooms_ooo_ticket_same_vendor",
        DROP CONSTRAINT "ck_rooms_ooo_fields",
        DROP CONSTRAINT "ck_rooms_ooo_reason",
        DROP COLUMN "out_of_order_ticket_id",
        DROP COLUMN "out_of_order_until",
        DROP COLUMN "out_of_order_reason",
        DROP COLUMN "hk_status_by",
        DROP COLUMN "hk_status_at",
        DROP COLUMN "hk_status";`);
    await q.query(`DROP TABLE "maintenance_tickets";`);
  }
}
