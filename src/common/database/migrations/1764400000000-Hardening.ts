import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Day 16 hardening: POPIA retention and erasure, and closing PUBLIC's default
 * EXECUTE on the SECURITY DEFINER functions.
 *
 * Retention runs as suave_app inside each vendor's RLS (RetentionProcessor via
 * TenantRunner). Two things it must touch are deliberately out of suave_app's
 * reach, so each gets one narrow SECURITY DEFINER function rather than a wider
 * grant:
 *   - otp_challenges has no DELETE grant (codes are platform rows, not a
 *     vendor's), so purge_otp_challenges() removes expired ones;
 *   - a message's words and a delivery's recipient are fixed once written
 *     (column grants), so erase_guest_traces() redacts them for one guest of
 *     the CALLER'S vendor only. It reads the vendor from the same GUC RLS
 *     uses and refuses without one, so it cannot reach another tenant.
 *
 * Invoices are left whole: VAT records are kept five years by law (VAT Act
 * s55), which POPIA s14 allows. Consent records stay as evidence.
 */
export class Hardening1764400000000 implements MigrationInterface {
  name = 'Hardening1764400000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "guests" ADD COLUMN "erased_at" timestamptz;`);
    await q.query(`ALTER TABLE "guests" ADD COLUMN "erased_by" uuid;`);
    await q.query(`ALTER TABLE "guests" ADD COLUMN "erased_reason" text;`);
    // An erased profile keeps only its id and stays; anything personal left on
    // it is a bug the database should refuse, not a report should find.
    await q.query(`
      ALTER TABLE "guests" ADD CONSTRAINT "ck_guests_erased_empty" CHECK (
        "erased_at" IS NULL OR ("email" IS NULL AND "phone" IS NULL AND "identity" IS NULL
          AND "special" IS NULL AND "notes" IS NULL AND "vip_note" IS NULL AND NOT "marketing_consent"));`);

    await q.query(`
      CREATE FUNCTION purge_otp_challenges(p_keep_hours int) RETURNS int
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
      DECLARE n int;
      BEGIN
        -- Never shorter than an hour, whatever the caller asks: a code still
        -- being typed must not vanish under the guest.
        DELETE FROM otp_challenges WHERE created_at < now() - make_interval(hours => greatest(p_keep_hours, 1));
        GET DIAGNOSTICS n = ROW_COUNT;
        RETURN n;
      END; $$;`);

    // Ids only, as every platform reader here: the work itself happens inside
    // each vendor's RLS.
    await q.query(`
      CREATE FUNCTION retention_vendors() RETURNS TABLE ("vendorId" uuid)
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
        SELECT DISTINCT vendor_id FROM guests WHERE erased_at IS NULL ORDER BY vendor_id;
      $$;`);

    await q.query(`
      CREATE FUNCTION erase_guest_traces(p_guest uuid) RETURNS json
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
      DECLARE
        v uuid := NULLIF(current_setting('app.current_vendor_id', true), '')::uuid;
        n_messages int; n_deliveries int;
      BEGIN
        IF v IS NULL THEN
          RAISE EXCEPTION 'NO_TENANT: erase_guest_traces needs app.current_vendor_id' USING ERRCODE = 'insufficient_privilege';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM guests WHERE id = p_guest AND vendor_id = v AND erased_at IS NOT NULL) THEN
          RAISE EXCEPTION 'NOT_ERASED: erase the guest profile first' USING ERRCODE = 'check_violation';
        END IF;
        UPDATE messages m SET body = '[Removed: guest''s personal information erased]', subject = NULL,
               recipient = NULL, attempts = '[]', error = NULL
          FROM conversations c
         WHERE c.id = m.conversation_id AND c.vendor_id = v AND m.vendor_id = v AND c.guest_id = p_guest;
        GET DIAGNOSTICS n_messages = ROW_COUNT;
        UPDATE conversations SET last_message_preview = NULL, status = 'closed', updated_at = now()
         WHERE vendor_id = v AND guest_id = p_guest;
        UPDATE document_deliveries d SET recipient = '[erased]'
         WHERE d.vendor_id = v AND (
           d.invoice_id IN (SELECT i.id FROM invoices i JOIN reservations r ON r.id = i.reservation_id
                             WHERE r.guest_id = p_guest AND r.vendor_id = v)
           OR d.posting_id IN (SELECT fp.id FROM folio_postings fp JOIN folios f ON f.id = fp.folio_id
                                JOIN reservations r ON r.id = f.reservation_id
                               WHERE r.guest_id = p_guest AND r.vendor_id = v));
        GET DIAGNOSTICS n_deliveries = ROW_COUNT;
        RETURN json_build_object('messages', n_messages, 'deliveries', n_deliveries);
      END; $$;`);

    for (const f of ['purge_otp_challenges(int)', 'retention_vendors()', 'erase_guest_traces(uuid)']) {
      await q.query(`REVOKE ALL ON FUNCTION ${f} FROM PUBLIC;`);
      await q.query(`GRANT EXECUTE ON FUNCTION ${f} TO suave_app;`);
    }

    // Postgres grants EXECUTE to PUBLIC on every new function, and the initial
    // schema's readers never took it back; any role able to log in could call
    // them. Only suave_app needs them. test/rls-isolation.spec.ts now fails if
    // a SECURITY DEFINER function is left open to PUBLIC.
    await q.query(`
      DO $$
      DECLARE f record;
      BEGIN
        FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                  WHERE n.nspname = 'public' AND p.prosecdef LOOP
          EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.sig);
          EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO suave_app', f.sig);
        END LOOP;
      END $$;`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`
      DO $$
      DECLARE f record;
      BEGIN
        FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                  WHERE n.nspname = 'public' AND p.prosecdef LOOP
          EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO PUBLIC', f.sig);
        END LOOP;
      END $$;`);
    await q.query(`DROP FUNCTION IF EXISTS erase_guest_traces(uuid);`);
    await q.query(`DROP FUNCTION IF EXISTS retention_vendors();`);
    await q.query(`DROP FUNCTION IF EXISTS purge_otp_challenges(int);`);
    await q.query(`ALTER TABLE "guests" DROP CONSTRAINT IF EXISTS "ck_guests_erased_empty";`);
    await q.query(`ALTER TABLE "guests" DROP COLUMN IF EXISTS "erased_reason";`);
    await q.query(`ALTER TABLE "guests" DROP COLUMN IF EXISTS "erased_by";`);
    await q.query(`ALTER TABLE "guests" DROP COLUMN IF EXISTS "erased_at";`);
  }
}
