import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantContextService } from '@common/tenancy/tenant-context.service';
import { rowsOf } from '@common/database/rows';
import { encryptedJson } from '@common/security/pii-crypto';
import { isE164, toE164 } from '@common/phone/e164';
import {
  cleanSpecial, IdKind, idNumberProblem, occasionDateProblem, SpecialInfo, specialWriteProblem,
} from './guest.rules';
import {
  CreateGuestDto, IdentityDto, ListGuestsDto, MarketingDto, OccasionDto, SpecialDto, UpdateGuestDto, WithdrawDto,
} from './guests.dto';

const COLS = `g.id, g.name, g.preferred_name AS "preferredName", g.email, g.phone, g.country, g.language, g.company,
  g.vip, g.vip_note AS "vipNote", g.tags, g.preferences, g.notes, g.identity_kind AS "identityKind",
  g.identity_last4 AS "identityLast4", g.special_consent_at AS "specialConsentAt",
  g.marketing_consent AS "marketingConsent", g.marketing_consent_at AS "marketingConsentAt",
  g.erased_at AS "erasedAt", g.erased_reason AS "erasedReason",
  g.created_at AS "createdAt", g.updated_at AS "updatedAt"`;

/** Stays that happened or will: what a guest's history and spend are made of. */
const COUNTED = `('confirmed','checked_in','checked_out')`;

export interface Identity { kind: IdKind; number: string; country: string | null; expires: string | null }

/**
 * Guest profiles. Identity documents and special personal information are
 * encrypted with the pii-crypto transformer before they reach SQL and
 * decrypted only when a profile is opened; lists never carry them.
 */
@Injectable()
export class GuestsService {
  constructor(private readonly tenant: TenantContextService) {}

  private q<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.tenant.getManager().query(sql, params).then(rowsOf<T>);
  }

  async list(dto: ListGuestsDto) {
    const term = (dto.q ?? '').trim();
    const like = term ? `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    const digits = term.replace(/\D/g, '');
    const phoneLike = digits.length >= 3 ? `%${digits.replace(/^0/, '')}%` : null;
    const rows = await this.q(
      `SELECT g.id, g.name, g.preferred_name AS "preferredName", g.email, g.phone, g.country, g.vip, g.tags,
              (SELECT count(*)::int FROM reservations r WHERE r.guest_id = g.id AND r.status IN ${COUNTED}) AS "stays",
              (SELECT to_char(max(r.check_out), 'YYYY-MM-DD') FROM reservations r
                WHERE r.guest_id = g.id AND r.status = 'checked_out') AS "lastStay",
              (SELECT to_char(min(r.check_in), 'YYYY-MM-DD') FROM reservations r
                WHERE r.guest_id = g.id AND r.status IN ('hold','confirmed') AND r.check_in >= current_date) AS "nextStay"
         FROM guests g
        WHERE ($1::text IS NULL OR g.name ILIKE $1 OR g.preferred_name ILIKE $1 OR g.email ILIKE $1 OR g.company ILIKE $1
               OR ($2::text IS NOT NULL AND g.phone LIKE $2))
          AND ($3::boolean IS NULL OR g.vip = $3)
        ORDER BY g.vip DESC, lower(g.name), g.created_at
        LIMIT $4`,
      [like, phoneLike, dto.vip === undefined ? null : dto.vip === 'true', dto.limit ?? 50],
    );
    return rows;
  }

  async get(id: string) {
    const [row] = await this.q(`SELECT ${COLS}, g.special FROM guests g WHERE g.id = $1`, [id]);
    if (!row) throw new NotFoundException('Guest not found');
    const { special, ...profile } = row;
    // Sequential on purpose: one request, one connection (CLAUDE.md).
    const occasions = await this.q(
      `SELECT id, kind, month, day, year, note FROM guest_occasions WHERE guest_id = $1 ORDER BY month, day, created_at`, [id],
    );
    const consents = await this.q(
      `SELECT c.purpose, c.granted, c.method, c.wording, c.created_at AS "at", u.name AS "actor"
         FROM guest_consents c LEFT JOIN users u ON u.id = c.actor_user_id
        WHERE c.guest_id = $1 ORDER BY c.created_at DESC, c.id`,
      [id],
    );
    const stays = await this.q(
      `SELECT r.id, r.reference, r.status, to_char(r.check_in, 'YYYY-MM-DD') AS "checkIn",
              to_char(r.check_out, 'YYYY-MM-DD') AS "checkOut", (r.check_out - r.check_in) AS "nights",
              r.adults, r.children, r.total_cents AS "totalCents", r.source, rm.name AS "roomName",
              rt.name AS "roomTypeName", p.name AS "propertyName", p.id AS "propertyId"
         FROM reservations r JOIN rooms rm ON rm.id = r.room_id JOIN room_types rt ON rt.id = r.room_type_id
         JOIN properties p ON p.id = r.property_id
        WHERE r.guest_id = $1 ORDER BY r.check_in DESC, r.created_at DESC`,
      [id],
    );
    const counted = stays.filter((s: any) => ['confirmed', 'checked_in', 'checked_out'].includes(s.status));
    const stayed = stays.filter((s: any) => ['checked_in', 'checked_out'].includes(s.status));
    return {
      ...profile,
      special: special ? (encryptedJson.from(special) as SpecialInfo) : null,
      occasions,
      consents,
      stays: stays.map((s: any) => ({ ...s, totalCents: Number(s.totalCents), nights: Number(s.nights) })),
      stats: {
        stays: counted.length,
        nights: stayed.reduce((n: number, s: any) => n + Number(s.nights), 0),
        spentCents: stayed.reduce((n: number, s: any) => n + Number(s.totalCents), 0),
        cancelled: stays.filter((s: any) => s.status === 'cancelled').length,
        noShows: stays.filter((s: any) => s.status === 'no_show').length,
      },
    };
  }

  async create(dto: CreateGuestDto) {
    const [row] = await this.q(
      `INSERT INTO guests (vendor_id, name, preferred_name, email, phone, country, language, company, vip, vip_note, tags,
                           preferences, notes, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING id`,
      [this.vendor(), dto.name.trim(), blank(dto.preferredName), this.email(dto.email), this.phone(dto.phone),
        upper(dto.country), blank(dto.language), blank(dto.company), dto.vip ?? false, blank(dto.vipNote),
        list(dto.tags), list(dto.preferences), blank(dto.notes), this.userId()],
    );
    return this.get(row.id);
  }

  async update(id: string, dto: UpdateGuestDto) {
    const cur = await this.current(id);
    const has = (k: keyof UpdateGuestDto) => dto[k] !== undefined;
    await this.q(
      `UPDATE guests SET name = $2, preferred_name = $3, email = $4, phone = $5, country = $6, language = $7, company = $8,
              vip = $9, vip_note = $10, tags = $11, preferences = $12, notes = $13, updated_at = now()
        WHERE id = $1`,
      [id, has('name') ? dto.name!.trim() : cur.name,
        has('preferredName') ? blank(dto.preferredName) : cur.preferredName,
        has('email') ? this.email(dto.email) : cur.email,
        has('phone') ? this.phone(dto.phone) : cur.phone,
        has('country') ? upper(dto.country) : cur.country,
        has('language') ? blank(dto.language) : cur.language,
        has('company') ? blank(dto.company) : cur.company,
        dto.vip ?? cur.vip,
        has('vipNote') ? blank(dto.vipNote) : cur.vipNote,
        has('tags') ? list(dto.tags) : cur.tags,
        has('preferences') ? list(dto.preferences) : cur.preferences,
        has('notes') ? blank(dto.notes) : cur.notes],
    );
    return this.get(id);
  }

  // ---- identity document ----

  async setIdentity(id: string, dto: IdentityDto) {
    await this.current(id);
    const number = dto.number.replace(/\s+/g, '').toUpperCase();
    const problem = idNumberProblem(dto.kind, number);
    if (problem) throw new BadRequestException(problem);
    const identity: Identity = {
      kind: dto.kind, number, country: upper(dto.country) ?? (dto.kind === 'sa_id' ? 'ZA' : null), expires: dto.expires ?? null,
    };
    await this.q(
      `UPDATE guests SET identity = $2::jsonb, identity_kind = $3, identity_last4 = $4, updated_at = now() WHERE id = $1`,
      [id, JSON.stringify(encryptedJson.to(identity)), dto.kind, number.slice(-4)],
    );
    return this.get(id);
  }

  /** The full document, decrypted. Owners and managers only (the controller sees to it). */
  async revealIdentity(id: string): Promise<Identity | null> {
    const [row] = await this.q(`SELECT identity FROM guests WHERE id = $1`, [id]);
    if (!row) throw new NotFoundException('Guest not found');
    return row.identity ? (encryptedJson.from(row.identity) as Identity) : null;
  }

  async clearIdentity(id: string) {
    await this.current(id);
    await this.q(`UPDATE guests SET identity = NULL, identity_kind = NULL, identity_last4 = NULL, updated_at = now() WHERE id = $1`, [id]);
    return this.get(id);
  }

  // ---- special personal information (POPIA s26-27) ----

  async setSpecial(id: string, dto: SpecialDto) {
    const cur = await this.current(id);
    const info = cleanSpecial(dto);
    const problem = specialWriteProblem(info, !!cur.specialConsentAt, !!dto.consent);
    if (problem) throw new BadRequestException(problem);
    if (dto.consent) await this.consent(id, 'special_information', true, dto.consent.method, dto.consent.wording.trim());
    if (!info) {
      // Saving nothing clears the notes but keeps the consent: the guest has not
      // withdrawn it. A consent given with nothing to note yet is still on file.
      await this.q(
        `UPDATE guests SET special = NULL, updated_at = now(),
                special_consent_at = CASE WHEN $2::boolean THEN now() ELSE special_consent_at END,
                special_consent_by = CASE WHEN $2::boolean THEN $3::uuid ELSE special_consent_by END
          WHERE id = $1`,
        [id, !!dto.consent, this.userId()],
      );
      return this.get(id);
    }
    await this.q(
      `UPDATE guests SET special = $2::jsonb, updated_at = now(),
              special_consent_at = CASE WHEN $3::boolean THEN now() ELSE special_consent_at END,
              special_consent_by = CASE WHEN $3::boolean THEN $4::uuid ELSE special_consent_by END
        WHERE id = $1`,
      [id, JSON.stringify(encryptedJson.to(info)), !!dto.consent, this.userId()],
    );
    return this.get(id);
  }

  /** Consent withdrawn: the information goes with it (POPIA s11(2)(b)), and the withdrawal is recorded. */
  async withdrawSpecial(id: string, dto: WithdrawDto) {
    const cur = await this.current(id);
    if (!cur.specialConsentAt) throw new BadRequestException('There is no consent on file to withdraw.');
    await this.q(
      `UPDATE guests SET special = NULL, special_consent_at = NULL, special_consent_by = NULL, updated_at = now() WHERE id = $1`,
      [id],
    );
    await this.consent(id, 'special_information', false, null, blank(dto.note));
    return this.get(id);
  }

  async setMarketing(id: string, dto: MarketingDto) {
    const cur = await this.current(id);
    if (dto.consent === cur.marketingConsent) return this.get(id);
    if (dto.consent && (!dto.method || !dto.wording?.trim())) {
      throw new BadRequestException('Say how the guest agreed to hear from you, and what they agreed to.');
    }
    await this.q(
      `UPDATE guests SET marketing_consent = $2, marketing_consent_at = CASE WHEN $2 THEN now() END, updated_at = now() WHERE id = $1`,
      [id, dto.consent],
    );
    await this.consent(id, 'marketing', dto.consent, dto.method ?? null, blank(dto.wording));
    return this.get(id);
  }

  // ---- occasions ----

  async addOccasion(id: string, dto: OccasionDto) {
    await this.current(id);
    const problem = occasionDateProblem(dto.month, dto.day, dto.year);
    if (problem) throw new BadRequestException(problem);
    await this.q(
      `INSERT INTO guest_occasions (vendor_id, guest_id, kind, month, day, year, note) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [this.vendor(), id, dto.kind, dto.month, dto.day, dto.year ?? null, blank(dto.note)],
    );
    return this.get(id);
  }

  async removeOccasion(id: string, occasionId: string) {
    const rows = await this.q(`DELETE FROM guest_occasions WHERE id = $1 AND guest_id = $2 RETURNING id`, [occasionId, id]);
    if (!rows.length) throw new NotFoundException('Occasion not found');
    return this.get(id);
  }

  // ---- for reservations ----

  /**
   * The profile a new booking belongs to: the one named, else the first
   * profile with the same email, else a new one. Name and phone alone never
   * merge two people: two "J Smith" bookings are not one guest.
   */
  async forBooking(i: { guestId?: string; name: string; email: string | null; phone: string | null }): Promise<string> {
    if (i.guestId) {
      const [hit] = await this.q(`SELECT id, erased_at AS "erasedAt" FROM guests WHERE id = $1`, [i.guestId]);
      if (!hit) throw new NotFoundException('Guest not found');
      if (hit.erasedAt) throw new ConflictException('This guest\'s personal information was erased. Book them as a new guest.');
      return hit.id;
    }
    if (i.email) {
      const [hit] = await this.q(`SELECT id FROM guests WHERE email = $1 ORDER BY created_at LIMIT 1`, [i.email]);
      if (hit) {
        // Fill a missing phone from the booking; never overwrite what the profile already has.
        if (i.phone) await this.q(`UPDATE guests SET phone = COALESCE(phone, $2) WHERE id = $1`, [hit.id, i.phone]);
        return hit.id;
      }
    }
    const [row] = await this.q(
      `INSERT INTO guests (vendor_id, name, email, phone, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [this.vendor(), i.name.trim(), i.email, i.phone, this.userId()],
    );
    return row.id;
  }

  // ---- helpers ----

  private async current(id: string) {
    const [row] = await this.q(`SELECT ${COLS} FROM guests g WHERE g.id = $1 FOR UPDATE OF g`, [id]);
    if (!row) throw new NotFoundException('Guest not found');
    // Erasure is final (POPIA): writing details back onto the profile would
    // quietly undo it. A returning guest gets a new profile.
    if (row.erasedAt) throw new ConflictException('This guest\'s personal information was erased. Add them as a new guest.');
    return row as any;
  }

  private consent(guestId: string, purpose: 'special_information' | 'marketing', granted: boolean, method: string | null, wording: string | null) {
    return this.q(
      `INSERT INTO guest_consents (vendor_id, guest_id, purpose, granted, method, wording, actor_user_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [this.vendor(), guestId, purpose, granted, method, wording, this.userId()],
    );
  }

  private vendor(): string {
    const v = this.tenant.vendorId;
    if (!v) throw new BadRequestException('Sign in to a property to manage its guests.');
    return v;
  }

  private userId(): string | null {
    return this.tenant.get()?.userId ?? null;
  }

  private email(raw: string | null | undefined): string | null {
    const t = blank(raw);
    return t ? t.toLowerCase() : null;
  }

  private phone(raw: string | null | undefined): string | null {
    const t = blank(raw);
    if (!t) return null;
    const e = toE164(t);
    if (!e || !isE164(e)) throw new BadRequestException('That phone number does not look right.');
    return e;
  }
}

function blank(s: string | null | undefined): string | null {
  const t = (s ?? '').trim();
  return t ? t : null;
}
const upper = (s: string | null | undefined) => (blank(s) ? s!.trim().toUpperCase() : null);
/** Trimmed, de-duplicated, empty entries dropped. */
const list = (xs: string[] | undefined) => [...new Set((xs ?? []).map((x) => x.trim()).filter(Boolean))];
