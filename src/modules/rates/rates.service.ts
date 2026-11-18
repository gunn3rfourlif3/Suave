import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantContextService } from '@common/tenancy/tenant-context.service';
import { rowsOf } from '@common/database/rows';
import {
  CreatePolicyDto, CreateRatePlanDto, CreateSeasonDto, PutPriceDto, QuoteDto, UpdatePolicyDto, UpdateRatePlanDto,
  UpdateSeasonDto,
} from './rates.dto';
import {
  CancellationPolicyRule, CancellationTier, nightsBetween, parseDate, policyProblems, PriceRow, quote, Quote, SeasonRule,
} from './quote.engine';

const blankToNull = (s: string | null | undefined) => {
  if (s === undefined) return undefined;
  const t = (s ?? '').trim();
  return t ? t : null;
};

// bigint comes back from pg as a string; cents stay well inside a safe integer.
const cents = (v: unknown) => Number(v);

const POLICY_COLS = `id, property_id AS "propertyId", name, description, non_refundable AS "nonRefundable", tiers,
  no_show_charge_percent AS "noShowChargePercent"`;
const PLAN_COLS = `id, property_id AS "propertyId", name, code, description, meal_plan AS "mealPlan",
  cancellation_policy_id AS "cancellationPolicyId", min_stay AS "minStay", max_stay AS "maxStay", active,
  sort_order AS "sortOrder"`;
// to_char, not the date itself: node-postgres turns a date into a JS Date at
// the server's local midnight, which shifts a night when the zone is not UTC.
const SEASON_COLS = `id, property_id AS "propertyId", name, to_char(start_date, 'YYYY-MM-DD') AS "startDate",
  to_char(end_date, 'YYYY-MM-DD') AS "endDate", priority, min_stay AS "minStay",
  closed_to_arrival AS "closedToArrival", closed_to_departure AS "closedToDeparture", stop_sell AS "stopSell"`;
const PRICE_COLS = `id, property_id AS "propertyId", rate_plan_id AS "ratePlanId", room_type_id AS "roomTypeId",
  season_id AS "seasonId", nightly_cents AS "nightlyCents", base_occupancy AS "baseOccupancy",
  extra_adult_cents AS "extraAdultCents", extra_child_cents AS "extraChildCents"`;

const presentPrice = (r: any) => ({
  ...r, nightlyCents: cents(r.nightlyCents), extraAdultCents: cents(r.extraAdultCents), extraChildCents: cents(r.extraChildCents),
});

/** Today's date where the property is, so "arrival in the past" flips at its midnight, not the server's. */
export function todayIn(timezone: string, now = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  } catch {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  }
}

/**
 * Rate plans, seasons, cancellation policies, prices, and quotes over them.
 *
 * Raw SQL on the RLS-scoped manager throughout: the shapes here are read far
 * more than written, and the quote must see exactly the columns the engine
 * expects. A foreign id is a 404, as in PropertiesService.
 */
@Injectable()
export class RatesService {
  constructor(private readonly tenant: TenantContextService) {}

  private q<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.tenant.getManager().query(sql, params).then(rowsOf<T>);
  }

  /** Everything the rates screen needs for one property in one call. */
  async forProperty(propertyId: string) {
    const property = await this.property(propertyId);
    // Sequential on purpose: every query shares the request's one transaction
    // connection, and overlapping queries on one pg client are deprecated (pg@9 refuses them).
    const roomTypes = await this.q(`SELECT id, name, code, max_occupancy AS "maxOccupancy" FROM room_types
               WHERE property_id = $1 AND deleted_at IS NULL ORDER BY sort_order, name`, [propertyId]);
    const policies = await this.q(`SELECT ${POLICY_COLS} FROM cancellation_policies WHERE property_id = $1 AND deleted_at IS NULL ORDER BY name`, [propertyId]);
    const plans = await this.q(`SELECT ${PLAN_COLS} FROM rate_plans WHERE property_id = $1 AND deleted_at IS NULL ORDER BY sort_order, name`, [propertyId]);
    const seasons = await this.q(`SELECT ${SEASON_COLS} FROM seasons WHERE property_id = $1 ORDER BY start_date, priority DESC, name`, [propertyId]);
    const prices = await this.q(`SELECT ${PRICE_COLS} FROM rate_prices WHERE property_id = $1`, [propertyId]);
    return { property, roomTypes, policies, plans, seasons, prices: prices.map(presentPrice) };
  }

  // ---- Cancellation policies ----

  async createPolicy(dto: CreatePolicyDto) {
    await this.property(dto.propertyId);
    const rule = { nonRefundable: dto.nonRefundable ?? false, tiers: dto.tiers ?? [], noShowChargePercent: dto.noShowChargePercent ?? 100 };
    this.refuse(policyProblems(rule));
    await this.nameFree('cancellation_policies', dto.propertyId, dto.name, 'a cancellation policy');
    const [row] = await this.q(
      `INSERT INTO cancellation_policies (vendor_id, property_id, name, description, non_refundable, tiers, no_show_charge_percent)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7) RETURNING ${POLICY_COLS}`,
      [this.vendor(), dto.propertyId, dto.name.trim(), blankToNull(dto.description) ?? null, rule.nonRefundable,
        JSON.stringify(rule.nonRefundable ? [] : this.sortTiers(rule.tiers)), rule.noShowChargePercent],
    );
    return row;
  }

  async updatePolicy(id: string, dto: UpdatePolicyDto) {
    const cur = await this.one(`SELECT ${POLICY_COLS} FROM cancellation_policies WHERE id = $1 AND deleted_at IS NULL`, [id], 'Cancellation policy');
    const next = {
      nonRefundable: dto.nonRefundable ?? cur.nonRefundable,
      tiers: dto.tiers ?? cur.tiers,
      noShowChargePercent: dto.noShowChargePercent ?? cur.noShowChargePercent,
    };
    this.refuse(policyProblems(next));
    if (dto.name !== undefined) await this.nameFree('cancellation_policies', cur.propertyId, dto.name, 'a cancellation policy', id);
    const [row] = await this.q(
      `UPDATE cancellation_policies SET name = $2, description = $3, non_refundable = $4, tiers = $5::jsonb,
              no_show_charge_percent = $6, updated_at = now()
        WHERE id = $1 RETURNING ${POLICY_COLS}`,
      [id, dto.name?.trim() ?? cur.name, dto.description !== undefined ? blankToNull(dto.description) ?? null : cur.description,
        next.nonRefundable, JSON.stringify(next.nonRefundable ? [] : this.sortTiers(next.tiers)), next.noShowChargePercent],
    );
    return row;
  }

  async removePolicy(id: string) {
    await this.one(`SELECT id FROM cancellation_policies WHERE id = $1 AND deleted_at IS NULL`, [id], 'Cancellation policy');
    const [used] = await this.q(`SELECT name FROM rate_plans WHERE cancellation_policy_id = $1 AND deleted_at IS NULL LIMIT 1`, [id]);
    if (used) throw new BadRequestException(`${used.name} uses this policy. Give it another policy first.`);
    await this.q(`UPDATE cancellation_policies SET deleted_at = now() WHERE id = $1`, [id]);
    return { id, deleted: true as const };
  }

  // ---- Rate plans ----

  async createRatePlan(dto: CreateRatePlanDto) {
    await this.property(dto.propertyId);
    if (dto.cancellationPolicyId) await this.policyOf(dto.cancellationPolicyId, dto.propertyId);
    this.stayRange(dto.minStay ?? 1, dto.maxStay ?? null);
    await this.nameFree('rate_plans', dto.propertyId, dto.name, 'a rate plan');
    const [row] = await this.q(
      `INSERT INTO rate_plans (vendor_id, property_id, name, code, description, meal_plan, cancellation_policy_id,
                               min_stay, max_stay, active, sort_order)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING ${PLAN_COLS}`,
      [this.vendor(), dto.propertyId, dto.name.trim(), blankToNull(dto.code)?.toUpperCase() ?? null,
        blankToNull(dto.description) ?? null, dto.mealPlan ?? 'room_only', dto.cancellationPolicyId ?? null,
        dto.minStay ?? 1, dto.maxStay ?? null, dto.active ?? true, dto.sortOrder ?? 0],
    );
    return row;
  }

  async updateRatePlan(id: string, dto: UpdateRatePlanDto) {
    const cur = await this.plan(id);
    if (dto.cancellationPolicyId) await this.policyOf(dto.cancellationPolicyId, cur.propertyId);
    const minStay = dto.minStay ?? cur.minStay;
    const maxStay = dto.maxStay !== undefined ? dto.maxStay : cur.maxStay;
    this.stayRange(minStay, maxStay);
    if (dto.name !== undefined) await this.nameFree('rate_plans', cur.propertyId, dto.name, 'a rate plan', id);
    const pick = <T>(v: T | undefined, old: T) => (v !== undefined ? v : old);
    const [row] = await this.q(
      `UPDATE rate_plans SET name = $2, code = $3, description = $4, meal_plan = $5, cancellation_policy_id = $6,
              min_stay = $7, max_stay = $8, active = $9, sort_order = $10, updated_at = now()
        WHERE id = $1 RETURNING ${PLAN_COLS}`,
      [id, dto.name?.trim() ?? cur.name,
        dto.code !== undefined ? blankToNull(dto.code)?.toUpperCase() ?? null : cur.code,
        dto.description !== undefined ? blankToNull(dto.description) ?? null : cur.description,
        pick(dto.mealPlan, cur.mealPlan), pick(dto.cancellationPolicyId, cur.cancellationPolicyId),
        minStay, maxStay, pick(dto.active, cur.active), pick(dto.sortOrder, cur.sortOrder)],
    );
    return row;
  }

  /** Soft delete: from Day 6 reservations point at the plan they were sold on. */
  async removeRatePlan(id: string) {
    await this.plan(id);
    await this.q(`UPDATE rate_plans SET deleted_at = now(), active = false WHERE id = $1`, [id]);
    return { id, deleted: true as const };
  }

  // ---- Seasons ----

  async createSeason(dto: CreateSeasonDto) {
    await this.property(dto.propertyId);
    this.seasonDates(dto.startDate, dto.endDate);
    const [row] = await this.q(
      `INSERT INTO seasons (vendor_id, property_id, name, start_date, end_date, priority, min_stay,
                            closed_to_arrival, closed_to_departure, stop_sell)
       VALUES ($1, $2, $3, $4::date, $5::date, $6, $7, $8, $9, $10) RETURNING ${SEASON_COLS}`,
      [this.vendor(), dto.propertyId, dto.name.trim(), dto.startDate, dto.endDate, dto.priority ?? 0, dto.minStay ?? null,
        dto.closedToArrival ?? false, dto.closedToDeparture ?? false, dto.stopSell ?? false],
    );
    return row;
  }

  async updateSeason(id: string, dto: UpdateSeasonDto) {
    const cur = await this.one(`SELECT ${SEASON_COLS} FROM seasons WHERE id = $1`, [id], 'Season');
    const startDate = dto.startDate ?? cur.startDate;
    const endDate = dto.endDate ?? cur.endDate;
    this.seasonDates(startDate, endDate);
    const pick = <T>(v: T | undefined, old: T) => (v !== undefined ? v : old);
    const [row] = await this.q(
      `UPDATE seasons SET name = $2, start_date = $3::date, end_date = $4::date, priority = $5, min_stay = $6,
              closed_to_arrival = $7, closed_to_departure = $8, stop_sell = $9, updated_at = now()
        WHERE id = $1 RETURNING ${SEASON_COLS}`,
      [id, dto.name?.trim() ?? cur.name, startDate, endDate, pick(dto.priority, cur.priority), pick(dto.minStay, cur.minStay),
        pick(dto.closedToArrival, cur.closedToArrival), pick(dto.closedToDeparture, cur.closedToDeparture),
        pick(dto.stopSell, cur.stopSell)],
    );
    return row;
  }

  /** Hard delete; its prices go with it (ON DELETE CASCADE). Reservations keep the prices they were sold at. */
  async removeSeason(id: string) {
    await this.one(`SELECT id FROM seasons WHERE id = $1`, [id], 'Season');
    await this.q(`DELETE FROM seasons WHERE id = $1`, [id]);
    return { id, deleted: true as const };
  }

  // ---- Prices ----

  async putPrice(dto: PutPriceDto) {
    const plan = await this.plan(dto.ratePlanId);
    // Checked here so the person reads a sentence; the composite foreign keys
    // refuse a cross-property cell regardless.
    const [type] = await this.q(`SELECT id, max_occupancy AS "maxOccupancy" FROM room_types
                                  WHERE id = $1 AND property_id = $2 AND deleted_at IS NULL`, [dto.roomTypeId, plan.propertyId]);
    if (!type) throw new NotFoundException('Room type not found in this property');
    if (dto.seasonId) {
      const [season] = await this.q(`SELECT id FROM seasons WHERE id = $1 AND property_id = $2`, [dto.seasonId, plan.propertyId]);
      if (!season) throw new NotFoundException('Season not found in this property');
    }
    const baseOccupancy = Math.min(dto.baseOccupancy ?? 2, type.maxOccupancy);
    const [row] = await this.q(
      `INSERT INTO rate_prices (vendor_id, property_id, rate_plan_id, room_type_id, season_id, nightly_cents,
                                base_occupancy, extra_adult_cents, extra_child_cents)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (rate_plan_id, room_type_id, season_id)
       DO UPDATE SET nightly_cents = EXCLUDED.nightly_cents, base_occupancy = EXCLUDED.base_occupancy,
                     extra_adult_cents = EXCLUDED.extra_adult_cents, extra_child_cents = EXCLUDED.extra_child_cents,
                     updated_at = now()
       RETURNING ${PRICE_COLS}`,
      [this.vendor(), plan.propertyId, plan.id, type.id, dto.seasonId ?? null, dto.nightlyCents, baseOccupancy,
        dto.extraAdultCents ?? 0, dto.extraChildCents ?? 0],
    );
    return presentPrice(row);
  }

  async removePrice(id: string) {
    await this.one(`SELECT id FROM rate_prices WHERE id = $1`, [id], 'Price');
    await this.q(`DELETE FROM rate_prices WHERE id = $1`, [id]);
    return { id, deleted: true as const };
  }

  // ---- Quotes ----

  /**
   * Quote a stay in one room type on one plan, or on every plan on sale. Each
   * plan carries its own figures and reasons, so a desk can see that the
   * flexible rate is sold out of its minimum stay while the non-refundable one
   * is not.
   */
  async quote(dto: QuoteDto, now = new Date()): Promise<{ roomTypeId: string; quotes: Quote[] }> {
    const [rt] = await this.q(
      `SELECT t.id, t.name, t.property_id AS "propertyId", t.max_occupancy AS "maxOccupancy",
              t.max_adults AS "maxAdults", t.max_children AS "maxChildren",
              p.timezone, p.tourism_levy_bps AS "tourismLevyBps", p.status
         FROM room_types t JOIN properties p ON p.id = t.property_id AND p.deleted_at IS NULL
        WHERE t.id = $1 AND t.deleted_at IS NULL`,
      [dto.roomTypeId],
    );
    if (!rt) throw new NotFoundException('Room type not found');

    const plans = await this.q(
      `SELECT ${PLAN_COLS} FROM rate_plans
        WHERE property_id = $1 AND deleted_at IS NULL AND ($2::uuid IS NULL OR id = $2::uuid)
          AND ($2::uuid IS NOT NULL OR active)
        ORDER BY sort_order, name`,
      [rt.propertyId, dto.ratePlanId ?? null],
    );
    if (dto.ratePlanId && !plans.length) throw new NotFoundException('Rate plan not found for this room type');

    const span = parseDate(dto.checkIn) !== null && parseDate(dto.checkOut) !== null;
    // Sequential: one transaction connection (see forProperty).
    const seasons = span
      ? await this.q<SeasonRule>(`SELECT ${SEASON_COLS} FROM seasons
                                   WHERE property_id = $1 AND start_date <= $3::date AND end_date >= $2::date`,
          [rt.propertyId, dto.checkIn, dto.checkOut])
      : [];
    const prices = await this.q(`SELECT ${PRICE_COLS} FROM rate_prices WHERE room_type_id = $1 AND rate_plan_id = ANY($2::uuid[])`,
      [rt.id, plans.map((p) => p.id)]);
    const policies = await this.q(`SELECT ${POLICY_COLS} FROM cancellation_policies WHERE id = ANY($1::uuid[])`,
      [plans.map((p) => p.cancellationPolicyId).filter(Boolean)]);
    const policyById = new Map<string, CancellationPolicyRule>(policies.map((p: any) => [p.id, p]));
    const today = todayIn(rt.timezone, now);

    const quotes = plans.map((plan) => {
      const q = quote({
        checkIn: dto.checkIn,
        checkOut: dto.checkOut,
        adults: dto.adults,
        children: dto.children ?? 0,
        roomType: rt,
        plan,
        prices: prices.filter((p: any) => p.ratePlanId === plan.id).map(presentPrice) as PriceRow[],
        seasons,
        policy: plan.cancellationPolicyId ? policyById.get(plan.cancellationPolicyId) ?? null : null,
        tourismLevyBps: rt.tourismLevyBps,
        today,
      });
      if (rt.status === 'archived') {
        q.available = false;
        q.problems.unshift('This property is archived.');
      }
      return q;
    });
    return { roomTypeId: rt.id, quotes };
  }

  // ---- helpers ----

  private vendor(): string {
    const v = this.tenant.vendorId;
    if (!v) throw new BadRequestException('Sign in to a property to manage its rates.');
    return v;
  }

  private refuse(problems: string[]) {
    if (problems.length) throw new BadRequestException(problems);
  }

  /** Stored furthest-first and stripped to the two fields, whatever the client sent. */
  private sortTiers(tiers: CancellationTier[]): CancellationTier[] {
    return [...tiers].sort((a, b) => b.daysBefore - a.daysBefore).map((t) => ({ daysBefore: t.daysBefore, chargePercent: t.chargePercent }));
  }

  private stayRange(minStay: number, maxStay: number | null) {
    if (maxStay != null && maxStay < minStay) throw new BadRequestException('Maximum stay cannot be shorter than minimum stay.');
  }

  private seasonDates(start: string, end: string) {
    if (parseDate(start) === null || parseDate(end) === null) throw new BadRequestException('Season dates must be real calendar dates.');
    if (end < start) throw new BadRequestException('A season cannot end before it starts.');
    if (nightsBetween(start, end) >= 732) throw new BadRequestException('A season can run for at most two years.');
  }

  private async one(sql: string, params: unknown[], what: string) {
    const [row] = await this.q(sql, params);
    if (!row) throw new NotFoundException(`${what} not found`);
    return row;
  }

  private property(id: string) {
    return this.one(
      `SELECT id, name, timezone, tourism_levy_bps AS "tourismLevyBps", status FROM properties WHERE id = $1 AND deleted_at IS NULL`,
      [id], 'Property',
    );
  }

  private plan(id: string) {
    return this.one(`SELECT ${PLAN_COLS} FROM rate_plans WHERE id = $1 AND deleted_at IS NULL`, [id], 'Rate plan');
  }

  private async policyOf(id: string, propertyId: string) {
    const [p] = await this.q(`SELECT id FROM cancellation_policies WHERE id = $1 AND property_id = $2 AND deleted_at IS NULL`, [id, propertyId]);
    if (!p) throw new NotFoundException('Cancellation policy not found in this property');
  }

  // Unique indexes are the guarantee; this turns a constraint name into a sentence
  // and keeps the request transaction usable.
  private async nameFree(table: 'rate_plans' | 'cancellation_policies', propertyId: string, name: string, what: string, exceptId?: string) {
    const [hit] = await this.q(
      `SELECT 1 FROM ${table} WHERE property_id = $1 AND deleted_at IS NULL AND lower(btrim(name)) = lower(btrim($2))
          AND ($3::uuid IS NULL OR id <> $3::uuid) LIMIT 1`,
      [propertyId, name, exceptId ?? null],
    );
    if (hit) throw new ConflictException(`This property already has ${what} called “${name.trim()}”.`);
  }
}
