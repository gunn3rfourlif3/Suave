import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Properties, room types and rooms: the sellable inventory every later day
 * (rates, reservations, housekeeping, iCal) hangs off.
 *
 * A vendor is the operating business (the tenant); it may run more than one
 * property. Each table is tenant-scoped with RLS ENABLE + FORCE and its
 * suave_app grant in this same file.
 *
 * Foreign keys carry vendor_id, and a room's type carries property_id too:
 * Postgres checks foreign keys beneath RLS, so a plain `room_type_id` key would
 * let a room in one property claim another property's (or another vendor's)
 * room type if the uuid were known. The composite keys make that impossible.
 * The `(id, vendor_id)` unique indexes on properties and rooms are there for
 * the same reason: rate plans and reservations will reference them that way.
 */
export class PropertiesRooms1763300000000 implements MigrationInterface {
  name = 'PropertiesRooms1763300000000';

  private readonly ctx = `NULLIF(current_setting('app.current_vendor_id', true), '')::uuid`;
  private readonly tables = ['properties', 'room_types', 'rooms'];

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "properties" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "vendor_id" uuid NOT NULL REFERENCES "vendors"("id"),
        "name" varchar NOT NULL CHECK (btrim("name") <> ''),
        "type" text NOT NULL DEFAULT 'boutique_hotel'
          CHECK ("type" IN ('boutique_hotel','villa','guesthouse','short_term_rental')),
        "description" text,
        "address" jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof("address") = 'object'),
        "email" varchar,
        "phone" varchar,
        "timezone" varchar NOT NULL DEFAULT 'Africa/Johannesburg',
        "check_in_time" time NOT NULL DEFAULT '14:00',
        "check_out_time" time NOT NULL DEFAULT '10:00',
        "status" text NOT NULL DEFAULT 'active' CHECK ("status" IN ('active','archived')),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        "deleted_at" timestamptz
      );`);
    await q.query(`CREATE UNIQUE INDEX "uq_properties_id_vendor" ON "properties" ("id", "vendor_id");`);
    // Two live properties with one name would be indistinguishable on every
    // screen and on the guest's confirmation; a deleted one frees its name.
    await q.query(`
      CREATE UNIQUE INDEX "uq_properties_vendor_name" ON "properties" ("vendor_id", lower(btrim("name")))
        WHERE "deleted_at" IS NULL;`);

    // max_occupancy is the sellable cap the quote and booking site enforce;
    // adults and children are optional finer caps beneath it (a villa that
    // sleeps six but only four adults). Beds are a list of {type, count}.
    await q.query(`
      CREATE TABLE "room_types" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "vendor_id" uuid NOT NULL REFERENCES "vendors"("id"),
        "property_id" uuid NOT NULL,
        "name" varchar NOT NULL CHECK (btrim("name") <> ''),
        "code" varchar,
        "description" text,
        "max_occupancy" int NOT NULL CHECK ("max_occupancy" BETWEEN 1 AND 30),
        "max_adults" int CHECK ("max_adults" BETWEEN 1 AND 30),
        "max_children" int CHECK ("max_children" BETWEEN 0 AND 30),
        "bed_configuration" jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof("bed_configuration") = 'array'),
        "amenities" text[] NOT NULL DEFAULT '{}',
        "size_sqm" int CHECK ("size_sqm" > 0),
        "sort_order" int NOT NULL DEFAULT 0,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        "deleted_at" timestamptz,
        CONSTRAINT "ck_room_types_adults_le_max" CHECK ("max_adults" IS NULL OR "max_adults" <= "max_occupancy"),
        CONSTRAINT "ck_room_types_children_le_max" CHECK ("max_children" IS NULL OR "max_children" <= "max_occupancy"),
        CONSTRAINT "fk_room_types_property_same_vendor"
          FOREIGN KEY ("property_id", "vendor_id") REFERENCES "properties" ("id", "vendor_id")
      );`);
    await q.query(`CREATE UNIQUE INDEX "uq_room_types_id_property_vendor" ON "room_types" ("id", "property_id", "vendor_id");`);
    await q.query(`CREATE INDEX "ix_room_types_property" ON "room_types" ("property_id", "sort_order");`);
    await q.query(`
      CREATE UNIQUE INDEX "uq_room_types_property_name" ON "room_types" ("property_id", lower(btrim("name")))
        WHERE "deleted_at" IS NULL;`);
    await q.query(`
      CREATE UNIQUE INDEX "uq_room_types_property_code" ON "room_types" ("property_id", upper("code"))
        WHERE "deleted_at" IS NULL AND "code" IS NOT NULL;`);

    // A room is one bookable unit: a hotel room, or the whole villa. `active`
    // takes it off sale without losing its history; housekeeping status (dirty,
    // clean, inspected, out of order) is a separate concern that lands on Day 12.
    await q.query(`
      CREATE TABLE "rooms" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "vendor_id" uuid NOT NULL REFERENCES "vendors"("id"),
        "property_id" uuid NOT NULL,
        "room_type_id" uuid NOT NULL,
        "name" varchar NOT NULL CHECK (btrim("name") <> ''),
        "floor" varchar,
        "notes" text,
        "active" boolean NOT NULL DEFAULT true,
        "sort_order" int NOT NULL DEFAULT 0,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        "deleted_at" timestamptz,
        CONSTRAINT "fk_rooms_property_same_vendor"
          FOREIGN KEY ("property_id", "vendor_id") REFERENCES "properties" ("id", "vendor_id"),
        CONSTRAINT "fk_rooms_type_same_property"
          FOREIGN KEY ("room_type_id", "property_id", "vendor_id")
          REFERENCES "room_types" ("id", "property_id", "vendor_id")
      );`);
    await q.query(`CREATE UNIQUE INDEX "uq_rooms_id_vendor" ON "rooms" ("id", "vendor_id");`);
    await q.query(`CREATE INDEX "ix_rooms_property" ON "rooms" ("property_id", "sort_order");`);
    await q.query(`CREATE INDEX "ix_rooms_room_type" ON "rooms" ("room_type_id");`);
    await q.query(`
      CREATE UNIQUE INDEX "uq_rooms_property_name" ON "rooms" ("property_id", lower(btrim("name")))
        WHERE "deleted_at" IS NULL;`);

    for (const t of this.tables) {
      await q.query(`ALTER TABLE "${t}" ENABLE ROW LEVEL SECURITY;`);
      await q.query(`ALTER TABLE "${t}" FORCE ROW LEVEL SECURITY;`);
      await q.query(`
        CREATE POLICY "${t}_tenant_isolation" ON "${t}"
        USING ("vendor_id" = ${this.ctx}) WITH CHECK ("vendor_id" = ${this.ctx});`);
    }

    // Same migration as the tables, always. DELETE is granted because
    // soft-delete is the service's choice, not a database guarantee.
    await q.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON "properties", "room_types", "rooms" TO suave_app;`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "rooms";`);
    await q.query(`DROP TABLE "room_types";`);
    await q.query(`DROP TABLE "properties";`);
  }
}
