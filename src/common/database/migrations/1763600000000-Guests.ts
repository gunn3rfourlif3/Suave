import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Guests: one profile per person a property looks after, so their stays,
 * preferences and occasions follow them from booking to booking.
 *
 * `identity` (ID or passport number) and `special` (allergies, dietary,
 * health, accessibility notes) hold AES-GCM envelopes written by the
 * pii-crypto transformer; the database never sees them in clear. Only the
 * document kind and its last four digits sit beside them, for display.
 *
 * `ck_guests_special_consent` makes special personal information impossible
 * to store without a recorded consent (POPIA s27(1)(a)), whatever writes the
 * row. guest_consents is the evidence: suave_app may read and append, never
 * rewrite it.
 *
 * reservations.guest_id stays nullable: the guest's name, email and phone on
 * the reservation remain the booking's own snapshot, and a row inserted
 * without a profile (an iCal import later) is still a valid booking. The API
 * always links one. Existing reservations are linked here, one profile per
 * vendor and email, or one per booking where there is no email.
 */
export class Guests1763600000000 implements MigrationInterface {
  name = 'Guests1763600000000';

  private readonly ctx = `NULLIF(current_setting('app.current_vendor_id', true), '')::uuid`;
  private readonly tables = ['guests', 'guest_occasions', 'guest_consents'];

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "guests" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "vendor_id" uuid NOT NULL REFERENCES "vendors"("id"),
        "name" varchar NOT NULL CHECK (btrim("name") <> ''),
        -- What the guest likes to be called: "Thandi", not "Mrs T. Mokoena".
        "preferred_name" varchar,
        "email" varchar CHECK ("email" IS NULL OR "email" = lower("email")),
        "phone" varchar,
        "country" char(2) CHECK ("country" IS NULL OR "country" ~ '^[A-Z]{2}$'),
        "language" varchar(8),
        "company" varchar,
        "vip" boolean NOT NULL DEFAULT false,
        "vip_note" text,
        "tags" text[] NOT NULL DEFAULT '{}',
        -- Ordinary likes and habits (feather pillows, still water). Anything about health goes in "special".
        "preferences" text[] NOT NULL DEFAULT '{}',
        "notes" text,
        "identity" jsonb,
        "identity_kind" text CHECK ("identity_kind" IN ('sa_id','passport','other')),
        "identity_last4" varchar(4),
        "special" jsonb,
        "special_consent_at" timestamptz,
        "special_consent_by" uuid,
        "marketing_consent" boolean NOT NULL DEFAULT false,
        "marketing_consent_at" timestamptz,
        "created_by" uuid,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "ck_guests_special_consent" CHECK ("special" IS NULL OR "special_consent_at" IS NOT NULL),
        CONSTRAINT "ck_guests_identity_shape" CHECK (("identity" IS NULL) = ("identity_kind" IS NULL))
      );`);
    await q.query(`CREATE UNIQUE INDEX "uq_guests_id_vendor" ON "guests" ("id", "vendor_id");`);
    await q.query(`CREATE INDEX "ix_guests_vendor_email" ON "guests" ("vendor_id", "email") WHERE "email" IS NOT NULL;`);
    await q.query(`CREATE INDEX "ix_guests_vendor_name" ON "guests" ("vendor_id", lower("name"));`);

    await q.query(`
      CREATE TABLE "guest_occasions" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "vendor_id" uuid NOT NULL REFERENCES "vendors"("id"),
        "guest_id" uuid NOT NULL,
        "kind" text NOT NULL CHECK ("kind" IN ('birthday','anniversary','honeymoon','celebration','other')),
        "month" int NOT NULL CHECK ("month" BETWEEN 1 AND 12),
        "day" int NOT NULL CHECK ("day" BETWEEN 1 AND 31),
        "year" int CHECK ("year" BETWEEN 1900 AND 2100),
        "note" text,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        -- 2000 is a leap year, so this accepts 29 Feb and refuses 31 Apr.
        CONSTRAINT "ck_guest_occasions_real_day" CHECK (make_date(2000, "month", 1) + ("day" - 1) < (make_date(2000, "month", 1) + interval '1 month')),
        CONSTRAINT "fk_guest_occasions_guest"
          FOREIGN KEY ("guest_id", "vendor_id") REFERENCES "guests" ("id", "vendor_id") ON DELETE CASCADE
      );`);
    await q.query(`CREATE INDEX "ix_guest_occasions_guest" ON "guest_occasions" ("guest_id");`);

    await q.query(`
      CREATE TABLE "guest_consents" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "vendor_id" uuid NOT NULL REFERENCES "vendors"("id"),
        "guest_id" uuid NOT NULL,
        "purpose" text NOT NULL CHECK ("purpose" IN ('special_information','marketing')),
        "granted" boolean NOT NULL,
        "method" text CHECK ("method" IN ('verbal','written','email','online')),
        -- What the guest agreed to, in the words used, so the consent can be shown later.
        "wording" text,
        "actor_user_id" uuid,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "ck_guest_consents_grant_has_method" CHECK (NOT "granted" OR ("method" IS NOT NULL AND "wording" IS NOT NULL)),
        CONSTRAINT "fk_guest_consents_guest"
          FOREIGN KEY ("guest_id", "vendor_id") REFERENCES "guests" ("id", "vendor_id")
      );`);
    await q.query(`CREATE INDEX "ix_guest_consents_guest" ON "guest_consents" ("guest_id", "created_at");`);

    await q.query(`ALTER TABLE "reservations" ADD COLUMN "guest_id" uuid;`);
    await q.query(`
      ALTER TABLE "reservations" ADD CONSTRAINT "fk_reservations_guest_same_vendor"
        FOREIGN KEY ("guest_id", "vendor_id") REFERENCES "guests" ("id", "vendor_id");`);
    await q.query(`CREATE INDEX "ix_reservations_guest" ON "reservations" ("guest_id", "check_in") WHERE "guest_id" IS NOT NULL;`);

    // Link what already exists. Runs as the migration role, beneath RLS.
    await q.query(`
      INSERT INTO guests (vendor_id, name, email, phone)
      SELECT DISTINCT ON (vendor_id, lower(guest_email)) vendor_id, guest_name, lower(guest_email), guest_phone
        FROM reservations WHERE guest_email IS NOT NULL
       ORDER BY vendor_id, lower(guest_email), created_at DESC;`);
    await q.query(`
      UPDATE reservations r SET guest_id = g.id
        FROM guests g
       WHERE r.guest_email IS NOT NULL AND g.vendor_id = r.vendor_id AND g.email = lower(r.guest_email);`);
    await q.query(`
      DO $$
      DECLARE r record; gid uuid;
      BEGIN
        FOR r IN SELECT id, vendor_id, guest_name, guest_phone FROM reservations WHERE guest_id IS NULL LOOP
          INSERT INTO guests (vendor_id, name, phone) VALUES (r.vendor_id, r.guest_name, r.guest_phone) RETURNING id INTO gid;
          UPDATE reservations SET guest_id = gid WHERE id = r.id;
        END LOOP;
      END $$;`);

    for (const t of this.tables) {
      await q.query(`ALTER TABLE "${t}" ENABLE ROW LEVEL SECURITY;`);
      await q.query(`ALTER TABLE "${t}" FORCE ROW LEVEL SECURITY;`);
      await q.query(`
        CREATE POLICY "${t}_tenant_isolation" ON "${t}"
        USING ("vendor_id" = ${this.ctx}) WITH CHECK ("vendor_id" = ${this.ctx});`);
    }
    // No DELETE on guests yet: a profile with stays is part of their history.
    // POPIA erasure on request arrives with the retention jobs (Day 16) and
    // scrubs the personal fields rather than breaking the bookings.
    await q.query(`GRANT SELECT, INSERT, UPDATE ON "guests" TO suave_app;`);
    await q.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON "guest_occasions" TO suave_app;`);
    await q.query(`GRANT SELECT, INSERT ON "guest_consents" TO suave_app;`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS "ix_reservations_guest";`);
    await q.query(`ALTER TABLE "reservations" DROP CONSTRAINT IF EXISTS "fk_reservations_guest_same_vendor";`);
    await q.query(`ALTER TABLE "reservations" DROP COLUMN IF EXISTS "guest_id";`);
    await q.query(`DROP TABLE "guest_consents";`);
    await q.query(`DROP TABLE "guest_occasions";`);
    await q.query(`DROP TABLE "guests";`);
  }
}
