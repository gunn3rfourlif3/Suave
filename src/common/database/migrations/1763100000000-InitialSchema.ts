import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Suave's single starting schema: identity, auth, platform administration,
 * API keys and the ledger, with row-level security and the app role.
 *
 * Replaces Locare's first 57 migrations rather than replaying them, so this
 * file is the whole truth about the platform tables. Every table below gets its
 * RLS policy (tenant tables) and its `suave_app` grant in this same file: a
 * table without the grant fails at runtime with "permission denied", never at
 * build time.
 *
 * Isolation model, as in Locare:
 *   - tenant tables carry vendor_id, with RLS ENABLED and FORCED, compared to
 *     the per-transaction GUC app.current_vendor_id set by RlsInterceptor;
 *   - `vendors` is scoped by its own id;
 *   - pre-auth and platform tables (users, otp_challenges, platform_admins,
 *     impersonation_events) are not vendor-scoped and are reached only by the
 *     auth code or through SECURITY DEFINER functions.
 */
export class InitialSchema1763100000000 implements MigrationInterface {
  name = 'InitialSchema1763100000000';

  /** NULLIF so a request with no vendor context matches no rows instead of
   *  failing on ''::uuid (Locare learnt this in RlsNullSafe). */
  private readonly ctx = `NULLIF(current_setting('app.current_vendor_id', true), '')::uuid`;

  private readonly tenantTables = ['memberships', 'api_keys', 'accounts', 'ledger_entries'];

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE EXTENSION IF NOT EXISTS "pgcrypto";`);
    await this.createAppRole(q);

    // ---- Identity ----
    await q.query(`
      CREATE TABLE "vendors" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name" varchar NOT NULL,
        "slug" varchar,
        "type" text NOT NULL DEFAULT 'boutique_hotel'
          CHECK ("type" IN ('boutique_hotel','villa','guesthouse','short_term_rental')),
        "status" varchar NOT NULL DEFAULT 'active',
        "config" jsonb NOT NULL DEFAULT '{}',
        "default_currency" varchar NOT NULL DEFAULT 'ZAR',
        "custom_domain" varchar,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now()
      );`);
    await q.query(`CREATE UNIQUE INDEX "uq_vendors_slug" ON "vendors" ("slug") WHERE "slug" IS NOT NULL;`);
    // The TLS allowlist and branding lookups run on unauthenticated requests,
    // including every first handshake for an unseen host: no sequential scans.
    await q.query(`CREATE INDEX "ix_vendors_custom_domain_lower" ON "vendors" (lower("custom_domain"));`);
    await q.query(`CREATE INDEX "ix_vendors_slug_lower" ON "vendors" (lower("slug"));`);

    await q.query(`
      CREATE TABLE "users" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "name" varchar,
        "email" varchar,
        "phone" varchar,
        "google_sub" varchar,
        "status" varchar NOT NULL DEFAULT 'active',
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now()
      );`);
    await q.query(`CREATE UNIQUE INDEX "uq_users_email" ON "users" ("email");`);
    await q.query(`CREATE INDEX "ix_users_phone" ON "users" ("phone");`);
    await q.query(`CREATE UNIQUE INDEX "uq_users_google_sub" ON "users" ("google_sub") WHERE "google_sub" IS NOT NULL;`);

    // Codes are stored hashed; the only plaintext is the delivery itself.
    await q.query(`
      CREATE TABLE "otp_challenges" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "destination" varchar NOT NULL,
        "code_hash" varchar NOT NULL,
        "expires_at" timestamptz NOT NULL,
        "consumed_at" timestamptz,
        "attempts" int NOT NULL DEFAULT 0,
        "created_at" timestamptz NOT NULL DEFAULT now()
      );`);
    await q.query(`CREATE INDEX "ix_otp_destination" ON "otp_challenges" ("destination", "created_at" DESC);`);

    await q.query(`
      CREATE TABLE "memberships" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "vendor_id" uuid NOT NULL REFERENCES "vendors"("id"),
        "user_id" uuid NOT NULL REFERENCES "users"("id"),
        "role" text NOT NULL
          CHECK ("role" IN ('vendor_owner','manager','front_desk','housekeeping','maintenance')),
        "status" text NOT NULL DEFAULT 'active' CHECK ("status" IN ('active','pending')),
        "scope" jsonb NOT NULL DEFAULT '{}',
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        "deleted_at" timestamptz
      );`);
    await q.query(`CREATE UNIQUE INDEX "uq_membership_vendor_user" ON "memberships" ("vendor_id","user_id");`);
    await q.query(`CREATE INDEX "ix_membership_user" ON "memberships" ("user_id");`);

    // ---- Platform administration (not vendor-scoped) ----
    // Grants are append-only: a revoke stamps revoked_at, because "who could do
    // this, and when" is asked after something has gone wrong.
    await q.query(`
      CREATE TABLE "platform_admins" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "email" text NOT NULL,
        "note" text,
        "granted_by" text,
        "granted_at" timestamptz NOT NULL DEFAULT now(),
        "revoked_by" text,
        "revoked_at" timestamptz
      );`);
    await q.query(`CREATE UNIQUE INDEX "uq_platform_admins_active_user" ON "platform_admins" ("user_id") WHERE "revoked_at" IS NULL;`);
    await q.query(`CREATE INDEX "ix_platform_admins_email" ON "platform_admins" (lower("email"));`);

    await q.query(`
      CREATE TABLE "impersonation_events" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "admin_user_id" uuid NOT NULL,
        "admin_email" text,
        "vendor_id" uuid NOT NULL,
        "vendor_name" text,
        "reason" text,
        "ip" text,
        "started_at" timestamptz NOT NULL DEFAULT now(),
        "ended_at" timestamptz
      );`);
    await q.query(`CREATE INDEX "ix_impersonation_events_started" ON "impersonation_events" ("started_at" DESC);`);

    // ---- API keys ----
    await q.query(`
      CREATE TABLE "api_keys" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "vendor_id" uuid NOT NULL REFERENCES "vendors"("id"),
        "name" varchar NOT NULL,
        "prefix" varchar NOT NULL,
        "key_hash" varchar NOT NULL,
        "scopes" jsonb NOT NULL DEFAULT '[]',
        "last_used_at" timestamptz,
        "revoked_at" timestamptz,
        "expires_at" timestamptz,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        "deleted_at" timestamptz
      );`);
    await q.query(`CREATE UNIQUE INDEX "uq_api_keys_prefix" ON "api_keys" ("prefix");`);

    // ---- Ledger ----
    // The chart of accounts itself (accommodation income, deferred revenue, VAT
    // output, ...) is seeded per property on Day 9; the tables exist now so
    // every later money feature posts into one place from the start.
    await q.query(`
      CREATE TABLE "accounts" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "vendor_id" uuid NOT NULL REFERENCES "vendors"("id"),
        "code" varchar NOT NULL,
        "name" varchar NOT NULL,
        "type" text NOT NULL CHECK ("type" IN ('asset','liability','income','expense','equity')),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        "deleted_at" timestamptz
      );`);
    await q.query(`CREATE UNIQUE INDEX "uq_accounts_vendor_code" ON "accounts" ("vendor_id","code");`);

    // Integer cents, and exactly one side of each line non-zero: a line that is
    // both or neither is always a bug, and cheaper to refuse than to reconcile.
    await q.query(`
      CREATE TABLE "ledger_entries" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "vendor_id" uuid NOT NULL REFERENCES "vendors"("id"),
        "transaction_id" uuid NOT NULL,
        "account_id" uuid NOT NULL REFERENCES "accounts"("id"),
        "debit_cents" bigint NOT NULL DEFAULT 0 CHECK ("debit_cents" >= 0),
        "credit_cents" bigint NOT NULL DEFAULT 0 CHECK ("credit_cents" >= 0),
        "currency" char(3) NOT NULL DEFAULT 'ZAR',
        "memo" text,
        "entity_ref" varchar,
        "posted_at" timestamptz NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "ck_ledger_one_side" CHECK (("debit_cents" = 0) <> ("credit_cents" = 0))
      );`);
    await q.query(`CREATE INDEX "ix_ledger_txn" ON "ledger_entries" ("transaction_id");`);
    await q.query(`CREATE INDEX "ix_ledger_account_posted" ON "ledger_entries" ("account_id", "posted_at");`);

    // Append-only. Locare uses DO INSTEAD NOTHING rules, which make an edit
    // look successful while changing nothing; Suave raises instead, so a buggy
    // "correction" fails loudly and gets written as a reversing posting.
    await q.query(`
      CREATE FUNCTION ledger_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'LEDGER_IMMUTABLE: ledger_entries is append-only; post a reversing entry instead'
          USING ERRCODE = 'restrict_violation';
      END; $$;`);
    await q.query(`
      CREATE TRIGGER "ledger_entries_no_update_delete"
        BEFORE UPDATE OR DELETE ON "ledger_entries"
        FOR EACH ROW EXECUTE FUNCTION ledger_append_only();`);
    await q.query(`
      CREATE TRIGGER "ledger_entries_no_truncate"
        BEFORE TRUNCATE ON "ledger_entries"
        FOR EACH STATEMENT EXECUTE FUNCTION ledger_append_only();`);

    // Every transaction balances, checked at COMMIT (deferred) so a posting can
    // insert its lines one at a time inside one database transaction.
    await q.query(`
      CREATE FUNCTION ledger_transaction_balances() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE v_debit bigint; v_credit bigint; v_currencies int;
      BEGIN
        SELECT coalesce(sum(debit_cents), 0), coalesce(sum(credit_cents), 0), count(DISTINCT currency)
          INTO v_debit, v_credit, v_currencies
          FROM ledger_entries WHERE transaction_id = NEW.transaction_id;
        IF v_debit <> v_credit THEN
          RAISE EXCEPTION 'LEDGER_UNBALANCED: transaction % debits % <> credits %',
            NEW.transaction_id, v_debit, v_credit USING ERRCODE = 'check_violation';
        END IF;
        IF v_currencies > 1 THEN
          RAISE EXCEPTION 'LEDGER_MIXED_CURRENCY: transaction %', NEW.transaction_id
            USING ERRCODE = 'check_violation';
        END IF;
        RETURN NULL;
      END; $$;`);
    await q.query(`
      CREATE CONSTRAINT TRIGGER "ledger_entries_balanced"
        AFTER INSERT ON "ledger_entries"
        DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION ledger_transaction_balances();`);

    // ---- Row-level security ----
    await q.query(`ALTER TABLE "vendors" ENABLE ROW LEVEL SECURITY;`);
    await q.query(`ALTER TABLE "vendors" FORCE ROW LEVEL SECURITY;`);
    await q.query(`
      CREATE POLICY "vendors_tenant_isolation" ON "vendors"
      USING ("id" = ${this.ctx}) WITH CHECK ("id" = ${this.ctx});`);
    for (const t of this.tenantTables) {
      await q.query(`ALTER TABLE "${t}" ENABLE ROW LEVEL SECURITY;`);
      await q.query(`ALTER TABLE "${t}" FORCE ROW LEVEL SECURITY;`);
      await q.query(`
        CREATE POLICY "${t}_tenant_isolation" ON "${t}"
        USING ("vendor_id" = ${this.ctx}) WITH CHECK ("vendor_id" = ${this.ctx});`);
    }

    // ---- SECURITY DEFINER readers ----
    // Each answers one narrow question that has to be asked outside a tenant
    // context. camelCase output columns are QUOTED: unquoted, they fold to
    // lowercase and every TypeScript caller silently reads undefined.
    await this.createFunctions(q);

    // ---- Grants (same migration as the tables, always) ----
    await q.query(`GRANT USAGE ON SCHEMA public TO suave_app;`);
    await q.query(`GRANT SELECT, UPDATE ON "vendors" TO suave_app;`);
    await q.query(`GRANT SELECT, INSERT, UPDATE ON "users", "otp_challenges" TO suave_app;`);
    await q.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON "memberships", "api_keys", "accounts" TO suave_app;`);
    // No UPDATE or DELETE: the trigger would refuse them anyway, and the grant
    // says so before the trigger has to.
    await q.query(`GRANT SELECT, INSERT ON "ledger_entries" TO suave_app;`);
    await q.query(`GRANT SELECT, INSERT, UPDATE ON "impersonation_events" TO suave_app;`);
    // platform_admins is reached only through its functions.
    await q.query(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO suave_app;`);
  }

  /**
   * The least-privileged runtime role. NOBYPASSRLS is the point of it.
   *
   * Its password is taken from APP_DATABASE_URL when that URL names suave_app,
   * so development and production set it the same way and no password lives
   * in this file. Without one the role exists but cannot log in, which fails
   * loudly at boot rather than quietly running as the owner.
   */
  private async createAppRole(q: QueryRunner): Promise<void> {
    await q.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'suave_app') THEN
        CREATE ROLE suave_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
      END IF;
    END $$;`);
    const url = process.env.APP_DATABASE_URL;
    if (!url) return;
    try {
      const u = new URL(url);
      if (decodeURIComponent(u.username) === 'suave_app' && u.password) {
        // ALTER ROLE cannot take a bind parameter; quote_literal makes the
        // value safe to splice.
        const [{ lit }] = await q.query(`SELECT quote_literal($1) AS lit`, [decodeURIComponent(u.password)]);
        await q.query(`ALTER ROLE suave_app PASSWORD ${lit}`);
      }
    } catch {
      /* not a URL we can read: leave the role passwordless */
    }
  }

  private async createFunctions(q: QueryRunner): Promise<void> {
    // Login: which property does this user belong to? Runs before any vendor
    // context exists, which RLS on memberships would otherwise block.
    await q.query(`
      CREATE FUNCTION auth_memberships_for_user(p_user uuid)
      RETURNS TABLE(vendor_id uuid, role text)
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
        SELECT m.vendor_id, m.role
          FROM memberships m
          JOIN vendors v ON v.id = m.vendor_id
         WHERE m.user_id = p_user
           AND m.deleted_at IS NULL
           AND m.status = 'active'
           AND v.status = 'active'
         ORDER BY m.created_at ASC;
      $$;`);

    await q.query(`
      CREATE FUNCTION platform_admin_is(p_email text)
      RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
        SELECT EXISTS (
          SELECT 1 FROM platform_admins
           WHERE lower(email) = lower(btrim(coalesce(p_email, '')))
             AND revoked_at IS NULL
             AND btrim(coalesce(p_email, '')) <> ''
        );
      $$;`);

    await q.query(`
      CREATE FUNCTION platform_admins_list()
      RETURNS TABLE (
        "id" uuid, "userId" uuid, "email" text, "name" text, "note" text,
        "grantedBy" text, "grantedAt" timestamptz, "revokedBy" text, "revokedAt" timestamptz
      ) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
        SELECT a.id, a.user_id, a.email, u.name, a.note,
               a.granted_by, a.granted_at, a.revoked_by, a.revoked_at
          FROM platform_admins a
          LEFT JOIN users u ON u.id = a.user_id
         ORDER BY (a.revoked_at IS NULL) DESC, a.revoked_at DESC NULLS FIRST, a.granted_at DESC;
      $$;`);

    // Creates the user when the address has never signed in: access is granted
    // to a person, who may be hired before their first login.
    await q.query(`
      CREATE FUNCTION platform_admin_grant(p_email text, p_name text, p_by text, p_note text)
      RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
      DECLARE v_email text; v_user uuid; v_id uuid;
      BEGIN
        v_email := lower(btrim(coalesce(p_email, '')));
        IF v_email = '' THEN RAISE EXCEPTION 'EMAIL_REQUIRED'; END IF;
        SELECT id INTO v_user FROM users WHERE lower(email) = v_email;
        IF v_user IS NULL THEN
          INSERT INTO users (name, email, status)
          VALUES (NULLIF(btrim(coalesce(p_name, '')), ''), v_email, 'active')
          RETURNING id INTO v_user;
        END IF;
        IF EXISTS (SELECT 1 FROM platform_admins WHERE user_id = v_user AND revoked_at IS NULL) THEN
          RAISE EXCEPTION 'ALREADY_ADMIN:%', v_email;
        END IF;
        INSERT INTO platform_admins (user_id, email, note, granted_by)
        VALUES (v_user, v_email, NULLIF(btrim(coalesce(p_note, '')), ''), lower(btrim(coalesce(p_by, ''))))
        RETURNING id INTO v_id;
        RETURN v_id;
      END; $$;`);

    // Both guards live in the database, under a row lock, so two admins
    // revoking each other at once cannot leave the platform with none.
    await q.query(`
      CREATE FUNCTION platform_admin_revoke(p_id uuid, p_by text)
      RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
      DECLARE v_email text; v_user uuid; v_by text; v_active int;
      BEGIN
        v_by := lower(btrim(coalesce(p_by, '')));
        SELECT email, user_id INTO v_email, v_user
          FROM platform_admins WHERE id = p_id AND revoked_at IS NULL
          FOR UPDATE;
        IF v_email IS NULL THEN RAISE EXCEPTION 'NOT_ADMIN'; END IF;
        IF lower(v_email) = v_by THEN RAISE EXCEPTION 'SELF_REVOKE'; END IF;
        SELECT count(*) INTO v_active FROM platform_admins WHERE revoked_at IS NULL;
        IF v_active <= 1 THEN RAISE EXCEPTION 'LAST_ADMIN'; END IF;
        UPDATE platform_admins SET revoked_at = now(), revoked_by = v_by WHERE id = p_id;
        RETURN v_user;
      END; $$;`);

    // What an address would lose by becoming a platform admin: sign-in stops at
    // the admin context, so their property access goes quiet.
    await q.query(`
      CREATE FUNCTION platform_admin_conflicts(p_email text)
      RETURNS TABLE ("kind" text, "label" text, "role" text)
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
        SELECT 'property'::text, v.name::text, m.role::text
          FROM memberships m
          JOIN users u ON u.id = m.user_id
          JOIN vendors v ON v.id = m.vendor_id
         WHERE lower(u.email) = lower(btrim(coalesce(p_email, '')))
           AND btrim(coalesce(p_email, '')) <> ''
           AND m.deleted_at IS NULL;
      $$;`);

    // Kept under Locare's names (platform_agencies, platform_agency) so the
    // copied auth and hosts code stays byte-comparable with PMS0.3.
    await q.query(`
      CREATE FUNCTION platform_agencies()
      RETURNS TABLE("vendorId" uuid, "name" text, "slug" text, "status" text)
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
        SELECT id, name, slug, status FROM vendors ORDER BY name;
      $$;`);

    await q.query(`
      CREATE FUNCTION platform_agency(p_vendor uuid)
      RETURNS TABLE("vendorId" uuid, "name" text, "slug" text, "status" text, "customDomain" text)
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
        SELECT id, name, slug, status, custom_domain FROM vendors WHERE id = p_vendor;
      $$;`);

    await q.query(`
      CREATE FUNCTION impersonation_target(p_vendor uuid)
      RETURNS TABLE("name" text, "status" text)
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
        SELECT name, status FROM vendors WHERE id = p_vendor;
      $$;`);

    // The uniqueness check lives here rather than in a service: two operators
    // setting one domain at the same moment would both read "free". A unique
    // index cannot say it, because NULL is the normal state.
    await q.query(`
      CREATE FUNCTION platform_set_custom_domain(p_vendor uuid, p_domain text)
      RETURNS TABLE("vendorId" uuid, "name" text, "slug" text, "customDomain" text)
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
      DECLARE v_domain text := nullif(btrim(lower(p_domain)), '');
              v_taken  text;
      BEGIN
        IF v_domain IS NOT NULL THEN
          SELECT v.name INTO v_taken FROM vendors v
           WHERE lower(v.custom_domain) = v_domain AND v.id <> p_vendor LIMIT 1;
          IF v_taken IS NOT NULL THEN
            RAISE EXCEPTION 'DOMAIN_TAKEN:%', v_taken USING ERRCODE = '23505';
          END IF;
        END IF;
        UPDATE vendors SET custom_domain = v_domain, updated_at = now() WHERE id = p_vendor;
        IF NOT FOUND THEN RAISE EXCEPTION 'VENDOR_NOT_FOUND'; END IF;
        RETURN QUERY SELECT v.id, v.name::text, v.slug::text, v.custom_domain::text FROM vendors v WHERE v.id = p_vendor;
      END; $$;`);

    // Returns only "is this ours?" — it cannot enumerate vendors or read names.
    // Only active properties count, so a suspended one stops getting renewals.
    await q.query(`
      CREATE FUNCTION tls_host_allowed(p_base text, p_slug text)
      RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
        SELECT EXISTS (
          SELECT 1 FROM vendors
           WHERE status = 'active'
             AND ((NULLIF(p_base,'') IS NOT NULL AND lower(custom_domain) = lower(p_base))
               OR (NULLIF(p_slug,'') IS NOT NULL AND lower(slug) = lower(p_slug)))
        );
      $$;`);

    await q.query(`
      CREATE FUNCTION public_branding(p_key text)
      RETURNS json LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
        SELECT json_build_object('name', name, 'slug', slug, 'branding', config->'branding')
          FROM vendors
         WHERE status = 'active' AND (slug = p_key OR lower(custom_domain) = lower(p_key))
         LIMIT 1;
      $$;`);

    await q.query(`
      CREATE FUNCTION api_key_lookup(p_prefix varchar)
      RETURNS TABLE(vendor_id uuid, key_hash varchar, scopes jsonb, revoked_at timestamptz, expires_at timestamptz)
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
        SELECT k.vendor_id, k.key_hash, k.scopes, k.revoked_at, k.expires_at
          FROM api_keys k JOIN vendors v ON v.id = k.vendor_id
         WHERE k.prefix = p_prefix AND k.deleted_at IS NULL AND v.status = 'active';
      $$;`);
  }

  /**
   * Present for completeness; Suave's rules forbid running migration:revert
   * against any database whose data matters, and this drops everything.
   */
  public async down(q: QueryRunner): Promise<void> {
    for (const f of [
      'api_key_lookup(varchar)', 'public_branding(text)', 'tls_host_allowed(text, text)',
      'platform_set_custom_domain(uuid, text)', 'impersonation_target(uuid)', 'platform_agency(uuid)',
      'platform_agencies()', 'platform_admin_conflicts(text)', 'platform_admin_revoke(uuid, text)',
      'platform_admin_grant(text, text, text, text)', 'platform_admins_list()', 'platform_admin_is(text)',
      'auth_memberships_for_user(uuid)',
    ]) {
      await q.query(`DROP FUNCTION IF EXISTS ${f};`);
    }
    for (const t of ['ledger_entries', 'accounts', 'api_keys', 'impersonation_events', 'platform_admins',
      'memberships', 'otp_challenges', 'users', 'vendors']) {
      await q.query(`DROP TABLE IF EXISTS "${t}";`);
    }
    await q.query(`DROP FUNCTION IF EXISTS ledger_transaction_balances();`);
    await q.query(`DROP FUNCTION IF EXISTS ledger_append_only();`);
  }
}
