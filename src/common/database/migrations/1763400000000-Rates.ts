import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Rates: cancellation policies, rate plans, seasons and the prices that tie a
 * plan, a room type and (optionally) a season together. The quote engine
 * (src/modules/rates/quote.engine.ts) reads exactly this shape.
 *
 * Every table is tenant-scoped (RLS ENABLE + FORCE, policy and suave_app grant
 * here). Every foreign key carries property_id and vendor_id, so a price can
 * only join a plan, room type and season of one property: Postgres checks
 * foreign keys beneath RLS, and a bare uuid key would let a price in one
 * property point at another property's season.
 *
 * Money is bigint cents, VAT-inclusive. Season dates are inclusive nights.
 */
export class Rates1763400000000 implements MigrationInterface {
  name = 'Rates1763400000000';

  private readonly ctx = `NULLIF(current_setting('app.current_vendor_id', true), '')::uuid`;
  private readonly tables = ['cancellation_policies', 'rate_plans', 'seasons', 'rate_prices'];

  public async up(q: QueryRunner): Promise<void> {
    // Optional tourism levy (TOMSA is 1% of the room rate excluding VAT), as
    // basis points so 1% is 100 and no float ever touches money.
    await q.query(`
      ALTER TABLE "properties"
        ADD COLUMN "tourism_levy_bps" int NOT NULL DEFAULT 0 CHECK ("tourism_levy_bps" BETWEEN 0 AND 1000);`);

    // tiers: [{daysBefore, chargePercent}]. Ordering and sanity are checked in
    // the API (policyProblems) because a CHECK over a jsonb array is unreadable.
    await q.query(`
      CREATE TABLE "cancellation_policies" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "vendor_id" uuid NOT NULL REFERENCES "vendors"("id"),
        "property_id" uuid NOT NULL,
        "name" varchar NOT NULL CHECK (btrim("name") <> ''),
        "description" text,
        "non_refundable" boolean NOT NULL DEFAULT false,
        "tiers" jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof("tiers") = 'array'),
        "no_show_charge_percent" int NOT NULL DEFAULT 100 CHECK ("no_show_charge_percent" BETWEEN 0 AND 100),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        "deleted_at" timestamptz,
        CONSTRAINT "fk_cancellation_policies_property"
          FOREIGN KEY ("property_id", "vendor_id") REFERENCES "properties" ("id", "vendor_id")
      );`);
    await q.query(`CREATE UNIQUE INDEX "uq_cancellation_policies_key" ON "cancellation_policies" ("id", "property_id", "vendor_id");`);
    await q.query(`
      CREATE UNIQUE INDEX "uq_cancellation_policies_name" ON "cancellation_policies" ("property_id", lower(btrim("name")))
        WHERE "deleted_at" IS NULL;`);

    // Soft-deleted, never removed: from Day 6 a reservation records the plan it
    // was sold on.
    await q.query(`
      CREATE TABLE "rate_plans" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "vendor_id" uuid NOT NULL REFERENCES "vendors"("id"),
        "property_id" uuid NOT NULL,
        "name" varchar NOT NULL CHECK (btrim("name") <> ''),
        "code" varchar,
        "description" text,
        "meal_plan" text NOT NULL DEFAULT 'room_only'
          CHECK ("meal_plan" IN ('room_only','bed_and_breakfast','half_board','full_board')),
        "cancellation_policy_id" uuid,
        "min_stay" int NOT NULL DEFAULT 1 CHECK ("min_stay" BETWEEN 1 AND 90),
        "max_stay" int CHECK ("max_stay" BETWEEN 1 AND 365),
        "active" boolean NOT NULL DEFAULT true,
        "sort_order" int NOT NULL DEFAULT 0,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        "deleted_at" timestamptz,
        CONSTRAINT "ck_rate_plans_stay" CHECK ("max_stay" IS NULL OR "max_stay" >= "min_stay"),
        CONSTRAINT "fk_rate_plans_property"
          FOREIGN KEY ("property_id", "vendor_id") REFERENCES "properties" ("id", "vendor_id"),
        CONSTRAINT "fk_rate_plans_policy_same_property"
          FOREIGN KEY ("cancellation_policy_id", "property_id", "vendor_id")
          REFERENCES "cancellation_policies" ("id", "property_id", "vendor_id")
      );`);
    await q.query(`CREATE UNIQUE INDEX "uq_rate_plans_key" ON "rate_plans" ("id", "property_id", "vendor_id");`);
    await q.query(`
      CREATE UNIQUE INDEX "uq_rate_plans_name" ON "rate_plans" ("property_id", lower(btrim("name")))
        WHERE "deleted_at" IS NULL;`);
    await q.query(`CREATE INDEX "ix_rate_plans_policy" ON "rate_plans" ("cancellation_policy_id");`);

    // Seasons may overlap on purpose (a festive week inside summer); priority
    // decides which one prices a night. Removing a season removes its prices.
    await q.query(`
      CREATE TABLE "seasons" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "vendor_id" uuid NOT NULL REFERENCES "vendors"("id"),
        "property_id" uuid NOT NULL,
        "name" varchar NOT NULL CHECK (btrim("name") <> ''),
        "start_date" date NOT NULL,
        "end_date" date NOT NULL,
        "priority" int NOT NULL DEFAULT 0 CHECK ("priority" BETWEEN 0 AND 100),
        "min_stay" int CHECK ("min_stay" BETWEEN 1 AND 90),
        "closed_to_arrival" boolean NOT NULL DEFAULT false,
        "closed_to_departure" boolean NOT NULL DEFAULT false,
        "stop_sell" boolean NOT NULL DEFAULT false,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "ck_seasons_dates" CHECK ("end_date" >= "start_date" AND "end_date" < "start_date" + 732),
        CONSTRAINT "fk_seasons_property"
          FOREIGN KEY ("property_id", "vendor_id") REFERENCES "properties" ("id", "vendor_id")
      );`);
    await q.query(`CREATE UNIQUE INDEX "uq_seasons_key" ON "seasons" ("id", "property_id", "vendor_id");`);
    await q.query(`CREATE INDEX "ix_seasons_property_dates" ON "seasons" ("property_id", "start_date", "end_date");`);

    await q.query(`
      CREATE TABLE "rate_prices" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "vendor_id" uuid NOT NULL REFERENCES "vendors"("id"),
        "property_id" uuid NOT NULL,
        "rate_plan_id" uuid NOT NULL,
        "room_type_id" uuid NOT NULL,
        "season_id" uuid,
        "nightly_cents" bigint NOT NULL CHECK ("nightly_cents" > 0),
        "base_occupancy" int NOT NULL DEFAULT 2 CHECK ("base_occupancy" BETWEEN 1 AND 30),
        "extra_adult_cents" bigint NOT NULL DEFAULT 0 CHECK ("extra_adult_cents" >= 0),
        "extra_child_cents" bigint NOT NULL DEFAULT 0 CHECK ("extra_child_cents" >= 0),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "fk_rate_prices_plan"
          FOREIGN KEY ("rate_plan_id", "property_id", "vendor_id") REFERENCES "rate_plans" ("id", "property_id", "vendor_id"),
        CONSTRAINT "fk_rate_prices_room_type"
          FOREIGN KEY ("room_type_id", "property_id", "vendor_id") REFERENCES "room_types" ("id", "property_id", "vendor_id"),
        CONSTRAINT "fk_rate_prices_season"
          FOREIGN KEY ("season_id", "property_id", "vendor_id") REFERENCES "seasons" ("id", "property_id", "vendor_id")
          ON DELETE CASCADE
      );`);
    // One base price and one price per season for each plan and room type.
    // NULLS NOT DISTINCT (Postgres 15+) makes the base price unique too.
    await q.query(`
      CREATE UNIQUE INDEX "uq_rate_prices_cell" ON "rate_prices" ("rate_plan_id", "room_type_id", "season_id") NULLS NOT DISTINCT;`);
    await q.query(`CREATE INDEX "ix_rate_prices_room_type" ON "rate_prices" ("room_type_id");`);
    await q.query(`CREATE INDEX "ix_rate_prices_season" ON "rate_prices" ("season_id");`);

    for (const t of this.tables) {
      await q.query(`ALTER TABLE "${t}" ENABLE ROW LEVEL SECURITY;`);
      await q.query(`ALTER TABLE "${t}" FORCE ROW LEVEL SECURITY;`);
      await q.query(`
        CREATE POLICY "${t}_tenant_isolation" ON "${t}"
        USING ("vendor_id" = ${this.ctx}) WITH CHECK ("vendor_id" = ${this.ctx});`);
    }
    await q.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON "cancellation_policies", "rate_plans", "seasons", "rate_prices" TO suave_app;`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "rate_prices";`);
    await q.query(`DROP TABLE "seasons";`);
    await q.query(`DROP TABLE "rate_plans";`);
    await q.query(`DROP TABLE "cancellation_policies";`);
    await q.query(`ALTER TABLE "properties" DROP COLUMN "tourism_levy_bps";`);
  }
}
