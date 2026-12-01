import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { TenantContextService } from '@common/tenancy/tenant-context.service';
import { TenantRunner } from '@common/tenancy/tenant-runner.service';
import { rowsOf } from '@common/database/rows';
import {
  ERASED_NAME, ERASURE_NOTE, GuestFacts, RetentionPolicy, erasureProblem, retentionActions, retentionPolicyFromEnv,
} from './retention.rules';

/** Per vendor per run; the job runs again in six hours for the rest. */
const BATCH = 500;

const FACTS = `
  SELECT g.id, g.marketing_consent AS "marketing",
         g.erased_at IS NOT NULL AS "erased",
         g.special IS NOT NULL AS "hasCareNotes",
         g.identity IS NOT NULL AS "hasIdentity",
         EXISTS (SELECT 1 FROM reservations r WHERE r.guest_id = g.id AND r.status IN ('checked_in','checked_out')) AS "stayed",
         (SELECT to_char(max(r.check_out), 'YYYY-MM-DD') FROM reservations r
           WHERE r.guest_id = g.id AND r.status IN ('checked_in','checked_out')) AS "lastStayEnd",
         to_char(greatest(
           g.created_at::date,
           (SELECT max(greatest(r.check_out, r.created_at::date)) FROM reservations r WHERE r.guest_id = g.id),
           (SELECT max(m.created_at)::date FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.guest_id = g.id)
         ), 'YYYY-MM-DD') AS "lastActivity",
         EXISTS (SELECT 1 FROM reservations r WHERE r.guest_id = g.id
                   AND (r.status = 'checked_in' OR (r.status IN ('enquiry','hold','confirmed') AND r.check_out >= current_date))) AS "liveStay",
         EXISTS (SELECT 1 FROM folios f JOIN reservations r ON r.id = f.reservation_id
                  WHERE r.guest_id = g.id AND f.status = 'open'
                    AND EXISTS (SELECT 1 FROM folio_postings fp WHERE fp.folio_id = f.id)) AS "openFolio"
    FROM guests g`;

type FactsRow = GuestFacts & { id: string; marketing: boolean };

export interface RetentionRun { vendors: number; careNotes: number; identities: number; erased: number; otps: number; failed: number }

/**
 * Applies retention.rules.ts. Runs as suave_app inside each vendor's RLS,
 * so a bug here can at worst touch one vendor's guests; the two things
 * suave_app may not do itself (delete platform OTP rows, rewrite fixed
 * message text) go through narrow SECURITY DEFINER functions.
 */
@Injectable()
export class RetentionService {
  private readonly log = new Logger('Retention');
  readonly policy: RetentionPolicy;

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly tenant: TenantContextService,
    private readonly runner: TenantRunner,
  ) {
    const { policy, warnings } = retentionPolicyFromEnv(process.env);
    for (const w of warnings) this.log.warn(w);
    this.policy = policy;
  }

  private q<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.tenant.getManager().query(sql, params).then(rowsOf<T>);
  }

  /** Every vendor in turn; one vendor failing does not stop the others. */
  async runAll(now = new Date()): Promise<RetentionRun> {
    const today = now.toISOString().slice(0, 10);
    const run: RetentionRun = { vendors: 0, careNotes: 0, identities: 0, erased: 0, otps: 0, failed: 0 };
    const [otp] = await this.ds.query(`SELECT purge_otp_challenges($1) AS n`, [this.policy.otpHours]);
    run.otps = Number(otp?.n ?? 0);
    const vendors: Array<{ vendorId: string }> = await this.ds.query(`SELECT "vendorId" FROM retention_vendors()`);
    for (const { vendorId } of vendors) {
      try {
        const r = await this.runner.runInVendorContext(vendorId, () => this.runForVendor(today));
        run.vendors++;
        run.careNotes += r.careNotes;
        run.identities += r.identities;
        run.erased += r.erased;
      } catch (e: any) {
        run.failed++;
        this.log.error(`Retention failed for vendor ${vendorId}: ${e?.message ?? e}`);
      }
    }
    if (run.careNotes || run.identities || run.erased || run.otps || run.failed) {
      this.log.log(`Retention: ${run.careNotes} care notes and ${run.identities} identity documents removed, ${run.erased} guests erased, ${run.otps} sign-in codes purged; ${run.failed} vendor(s) failed`);
    }
    return run;
  }

  /** One vendor, inside its RLS context. */
  async runForVendor(today: string) {
    const rows = await this.q<FactsRow>(`${FACTS} WHERE g.erased_at IS NULL ORDER BY g.created_at LIMIT $1`, [BATCH]);
    const out = { careNotes: 0, identities: 0, erased: 0 };
    for (const g of rows) {
      const actions = retentionActions(g, today, this.policy);
      if (actions.includes('erase')) {
        await this.eraseNow(g, null, 'Retention period ended');
        out.erased++;
        continue;
      }
      // updated_at is left alone: it feeds "last activity", and the job
      // tidying a profile is not the guest coming back.
      if (actions.includes('drop_care_notes')) {
        await this.q(`UPDATE guests SET special = NULL WHERE id = $1`, [g.id]);
        out.careNotes++;
      }
      if (actions.includes('drop_identity')) {
        await this.q(`UPDATE guests SET identity = NULL, identity_kind = NULL, identity_last4 = NULL WHERE id = $1`, [g.id]);
        out.identities++;
      }
    }
    return out;
  }

  /** An owner or manager acting on a guest's request (POPIA s24). */
  async erase(guestId: string, reason: string) {
    const why = reason?.trim();
    if (!why) throw new BadRequestException('Say why the information is being erased (for example, "guest asked by email on 3 March").');
    const [locked] = await this.q(`SELECT id FROM guests WHERE id = $1 FOR UPDATE`, [guestId]);
    if (!locked) throw new NotFoundException('Guest not found');
    const [g] = await this.q<FactsRow>(`${FACTS} WHERE g.id = $1`, [guestId]);
    const problem = erasureProblem(g);
    if (problem) throw new ConflictException(problem);
    const traces = await this.eraseNow(g, this.tenant.get()?.userId ?? null, why);
    return { id: guestId, erased: true, ...traces };
  }

  /** Assumes the caller has checked; the CHECK constraint backs it up. */
  private async eraseNow(g: FactsRow, actor: string | null, reason: string) {
    const vendorId = this.tenant.vendorId;
    await this.q(
      `UPDATE guests SET name = $2, preferred_name = NULL, email = NULL, phone = NULL, country = NULL, language = NULL,
              company = NULL, vip = false, vip_note = NULL, tags = '{}', preferences = '{}', notes = NULL,
              identity = NULL, identity_kind = NULL, identity_last4 = NULL, special = NULL,
              marketing_consent = false, erased_at = now(), erased_by = $3, erased_reason = $4, updated_at = now()
        WHERE id = $1`,
      [g.id, ERASED_NAME, actor, reason],
    );
    await this.q(`DELETE FROM guest_occasions WHERE guest_id = $1`, [g.id]);
    // The consent log is evidence and stays; it gains the withdrawal, so it
    // never reads as if marketing consent were still given.
    if (g.marketing) {
      await this.q(
        `INSERT INTO guest_consents (vendor_id, guest_id, purpose, granted, actor_user_id) VALUES ($1, $2, 'marketing', false, $3)`,
        [vendorId, g.id, actor],
      );
    }
    const stays = await this.q<{ id: string }>(
      `UPDATE reservations SET guest_name = $2, guest_email = NULL, guest_phone = NULL, notes = NULL, updated_at = now()
        WHERE guest_id = $1 RETURNING id`,
      [g.id, ERASED_NAME],
    );
    for (const s of stays) {
      await this.q(
        `INSERT INTO reservation_events (vendor_id, reservation_id, kind, actor_user_id, note) VALUES ($1, $2, 'change', $3, $4)`,
        [vendorId, s.id, actor, ERASURE_NOTE],
      );
    }
    const [traces] = await this.q<{ t: { messages: number; deliveries: number } }>(`SELECT erase_guest_traces($1) AS t`, [g.id]);
    return { stays: stays.length, messages: traces?.t?.messages ?? 0, deliveries: traces?.t?.deliveries ?? 0 };
  }
}
