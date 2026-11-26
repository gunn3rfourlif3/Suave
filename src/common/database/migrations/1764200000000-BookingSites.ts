import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The direct booking site: one per property, switched on by its owner.
 *
 * A guest arrives with no session and no tenant, so the site is found from
 * the request's host by a SECURITY DEFINER reader that returns ids only; every
 * read and write after that runs inside the vendor's own RLS context, exactly
 * like the payment page.
 *
 * A property may have its own domain for the site (kloofhouse.co.za). That
 * domain must be able to get a certificate and render the property's brand,
 * so tls_host_allowed and public_branding are replaced to recognise it. Their
 * signatures are unchanged, so callers are untouched.
 *
 * reservations.request_key makes "Book" safe to press twice: the guest's
 * browser sends one key per attempt, and a second insert with it is refused
 * by the unique index, not by a check that a race could slip past.
 */
export class BookingSites1764200000000 implements MigrationInterface {
  name = 'BookingSites1764200000000';

  private readonly ctx = `NULLIF(current_setting('app.current_vendor_id', true), '')::uuid`;

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "booking_sites" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "vendor_id" uuid NOT NULL REFERENCES "vendors"("id"),
        "property_id" uuid NOT NULL,
        "enabled" boolean NOT NULL DEFAULT false,
        "slug" varchar NOT NULL CHECK ("slug" ~ '^[a-z0-9]([a-z0-9-]{0,58}[a-z0-9])?$'),
        "domain" varchar CHECK ("domain" IS NULL OR ("domain" = lower("domain") AND "domain" ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,63}$')),
        "headline" varchar CHECK ("headline" IS NULL OR length("headline") <= 160),
        "intro" text CHECK ("intro" IS NULL OR length("intro") <= 2000),
        "brand_color" varchar CHECK ("brand_color" IS NULL OR "brand_color" ~ '^#[0-9a-f]{6}$'),
        "terms" text CHECK ("terms" IS NULL OR length("terms") <= 8000),
        "payment" text NOT NULL DEFAULT 'deposit' CHECK ("payment" IN ('deposit','full','guarantee')),
        "hold_minutes" int NOT NULL DEFAULT 30 CHECK ("hold_minutes" BETWEEN 10 AND 120),
        "min_lead_days" int NOT NULL DEFAULT 0 CHECK ("min_lead_days" BETWEEN 0 AND 30),
        "max_advance_days" int NOT NULL DEFAULT 540 CHECK ("max_advance_days" BETWEEN 30 AND 730),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "fk_booking_sites_property_same_vendor"
          FOREIGN KEY ("property_id", "vendor_id") REFERENCES "properties" ("id", "vendor_id")
      );`);
    await q.query(`CREATE UNIQUE INDEX "uq_booking_sites_property" ON "booking_sites" ("property_id");`);
    await q.query(`CREATE UNIQUE INDEX "uq_booking_sites_vendor_slug" ON "booking_sites" ("vendor_id", "slug");`);
    // Platform-wide on purpose: one domain can only ever open one property's
    // site. Uniqueness is checked beneath RLS, which is what makes it global.
    await q.query(`CREATE UNIQUE INDEX "uq_booking_sites_domain" ON "booking_sites" ("domain") WHERE "domain" IS NOT NULL;`);

    await q.query(`ALTER TABLE "booking_sites" ENABLE ROW LEVEL SECURITY;`);
    await q.query(`ALTER TABLE "booking_sites" FORCE ROW LEVEL SECURITY;`);
    await q.query(`
      CREATE POLICY "booking_sites_tenant_isolation" ON "booking_sites"
      USING ("vendor_id" = ${this.ctx}) WITH CHECK ("vendor_id" = ${this.ctx});`);
    // No DELETE: a site is switched off, so its slug and domain history stay put.
    await q.query(`GRANT SELECT, INSERT, UPDATE ON "booking_sites" TO suave_app;`);

    await q.query(`ALTER TABLE "reservations" ADD COLUMN "request_key" uuid;`);
    await q.query(`
      CREATE UNIQUE INDEX "uq_reservations_request_key" ON "reservations" ("vendor_id", "request_key")
        WHERE "request_key" IS NOT NULL;`);

    // The site behind a key: a property's own domain first (only that site),
    // otherwise every enabled site of the vendor whose slug or custom domain it
    // is. Ids and the slug only; the caller reads the rest under RLS.
    await q.query(`
      CREATE FUNCTION booking_sites_for_key(p_key text)
      RETURNS TABLE ("vendorId" uuid, "propertyId" uuid, "slug" text, "name" text, "matchedBy" text)
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
        WITH live AS (
          SELECT s.vendor_id, s.property_id, s.slug::text AS slug, p.name::text AS name, s.domain, v.slug AS vslug, v.custom_domain
            FROM booking_sites s
            JOIN properties p ON p.id = s.property_id AND p.deleted_at IS NULL AND p.status = 'active'
            JOIN vendors v ON v.id = s.vendor_id AND v.status = 'active'
           WHERE s.enabled
        ), by_domain AS (
          SELECT vendor_id, property_id, slug, name, 'domain'::text FROM live WHERE domain = lower(btrim(p_key))
        )
        SELECT * FROM by_domain
        UNION ALL
        SELECT vendor_id, property_id, slug, name, 'vendor'::text FROM live
         WHERE NOT EXISTS (SELECT 1 FROM by_domain)
           AND (vslug = btrim(p_key) OR lower(custom_domain) = lower(btrim(p_key)))
        ORDER BY 4
      $$;`);
    await q.query(`REVOKE ALL ON FUNCTION booking_sites_for_key(text) FROM PUBLIC;`);
    await q.query(`GRANT EXECUTE ON FUNCTION booking_sites_for_key(text) TO suave_app;`);

    // Whether a domain is already someone else's: another property's site, or
    // any vendor's back-office domain. A boolean only, so it reveals nothing
    // the unique index would not.
    await q.query(`
      CREATE FUNCTION booking_domain_taken(p_domain text, p_property uuid)
      RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
        SELECT EXISTS (SELECT 1 FROM booking_sites WHERE domain = lower(p_domain) AND property_id <> p_property)
            OR EXISTS (SELECT 1 FROM vendors WHERE lower(custom_domain) = lower(p_domain));
      $$;`);
    await q.query(`REVOKE ALL ON FUNCTION booking_domain_taken(text, uuid) FROM PUBLIC;`);
    await q.query(`GRANT EXECUTE ON FUNCTION booking_domain_taken(text, uuid) TO suave_app;`);

    await q.query(`
      CREATE OR REPLACE FUNCTION tls_host_allowed(p_base text, p_slug text)
      RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
        SELECT EXISTS (
          SELECT 1 FROM vendors
           WHERE status = 'active'
             AND ((NULLIF(p_base,'') IS NOT NULL AND lower(custom_domain) = lower(p_base))
               OR (NULLIF(p_slug,'') IS NOT NULL AND lower(slug) = lower(p_slug)))
        ) OR EXISTS (
          SELECT 1 FROM booking_sites s
            JOIN vendors v ON v.id = s.vendor_id AND v.status = 'active'
           WHERE s.enabled AND NULLIF(p_base,'') IS NOT NULL AND s.domain = lower(p_base)
        );
      $$;`);

    // A property's own domain wears the vendor's theme with the property's
    // name and, if set, its own brand colour.
    await q.query(`
      CREATE OR REPLACE FUNCTION public_branding(p_key text)
      RETURNS json LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
        SELECT b FROM (
          SELECT 1 AS rank, json_build_object('name', name, 'slug', slug, 'branding', config->'branding') AS b
            FROM vendors
           WHERE status = 'active' AND (slug = p_key OR lower(custom_domain) = lower(p_key))
          UNION ALL
          SELECT 2, json_build_object(
                   'name', p.name, 'slug', v.slug,
                   'branding', COALESCE(v.config->'branding', '{}'::jsonb)
                     || jsonb_build_object('logo', COALESCE(v.config->'branding'->'logo', '{}'::jsonb) || jsonb_build_object('text', p.name))
                     || jsonb_build_object('colors', COALESCE(v.config->'branding'->'colors', '{}'::jsonb)
                          || CASE WHEN s.brand_color IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('brand', s.brand_color) END))
            FROM booking_sites s
            JOIN vendors v ON v.id = s.vendor_id AND v.status = 'active'
            JOIN properties p ON p.id = s.property_id AND p.deleted_at IS NULL
           WHERE s.enabled AND s.domain = lower(p_key)
        ) x ORDER BY rank LIMIT 1;
      $$;`);
  }

  /** Present for completeness; Suave's rules forbid migration:revert where data matters. */
  public async down(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE OR REPLACE FUNCTION public_branding(p_key text)
      RETURNS json LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
        SELECT json_build_object('name', name, 'slug', slug, 'branding', config->'branding')
          FROM vendors
         WHERE status = 'active' AND (slug = p_key OR lower(custom_domain) = lower(p_key))
         LIMIT 1;
      $$;`);
    await q.query(`
      CREATE OR REPLACE FUNCTION tls_host_allowed(p_base text, p_slug text)
      RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
        SELECT EXISTS (
          SELECT 1 FROM vendors
           WHERE status = 'active'
             AND ((NULLIF(p_base,'') IS NOT NULL AND lower(custom_domain) = lower(p_base))
               OR (NULLIF(p_slug,'') IS NOT NULL AND lower(slug) = lower(p_slug)))
        );
      $$;`);
    await q.query(`DROP FUNCTION IF EXISTS booking_domain_taken(text, uuid);`);
    await q.query(`DROP FUNCTION IF EXISTS booking_sites_for_key(text);`);
    await q.query(`DROP INDEX IF EXISTS "uq_reservations_request_key";`);
    await q.query(`ALTER TABLE "reservations" DROP COLUMN IF EXISTS "request_key";`);
    await q.query(`DROP TABLE "booking_sites";`);
  }
}
