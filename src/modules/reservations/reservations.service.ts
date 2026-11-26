import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException,
} from '@nestjs/common';
import { TenantContextService } from '@common/tenancy/tenant-context.service';
import { rowsOf } from '@common/database/rows';
import { isE164, toE164 } from '@common/phone/e164';
import { RatesService, todayIn } from '../rates/rates.service';
import { GuestsService } from '../guests/guests.service';
import { PaymentsService } from '../payments/payments.service';
import { HousekeepingService } from '../housekeeping/housekeeping.service';
import { outOfOrderProblem, RoomStatus } from '../housekeeping/housekeeping.rules';
import { formatDate, nightsBetween, parseDate, Quote } from '../rates/quote.engine';
import {
  ACTIVE_STATUSES, changeProblem, InitialStatus, isActive, makeReference, ReservationStatus, STATUS_LABELS,
  transitionProblem,
} from './reservation-status';
import {
  AvailabilityDto, ChangeStayDto, CreateReservationDto, ListReservationsDto, StatusDto, UpdateReservationDto,
} from './reservations.dto';

const DEFAULT_HOLD_HOURS = 48;
const MAX_NIGHTS = 366;
const ACTIVE_SQL = `(${ACTIVE_STATUSES.map((s) => `'${s}'`).join(',')})`;
const PRICE_SETTERS = ['vendor_owner', 'manager'];

const COLS = `r.id, r.property_id AS "propertyId", r.room_id AS "roomId", r.room_type_id AS "roomTypeId",
  r.rate_plan_id AS "ratePlanId", r.reference, r.status,
  to_char(r.check_in, 'YYYY-MM-DD') AS "checkIn", to_char(r.check_out, 'YYYY-MM-DD') AS "checkOut",
  r.adults, r.children, r.guest_id AS "guestId", COALESCE(g.vip, false) AS "guestVip", r.guest_name AS "guestName", r.guest_email AS "guestEmail", r.guest_phone AS "guestPhone",
  r.notes, r.source, r.total_cents AS "totalCents", r.hold_expires_at AS "holdExpiresAt",
  r.confirmed_at AS "confirmedAt", r.checked_in_at AS "checkedInAt", r.checked_out_at AS "checkedOutAt",
  r.cancelled_at AS "cancelledAt", r.cancellation_reason AS "cancellationReason", r.created_at AS "createdAt",
  rm.name AS "roomName", rt.name AS "roomTypeName", rp.name AS "ratePlanName"`;
const FROM = `reservations r
  JOIN rooms rm ON rm.id = r.room_id
  JOIN room_types rt ON rt.id = r.room_type_id
  LEFT JOIN rate_plans rp ON rp.id = r.rate_plan_id
  LEFT JOIN guests g ON g.id = r.guest_id`;

const present = (r: any) => (r ? { ...r, totalCents: Number(r.totalCents) } : r);

interface RoomRow {
  id: string; name: string; propertyId: string; roomTypeId: string; active: boolean; maxOccupancy: number;
  propertyName: string; timezone: string; hkStatus: RoomStatus; outOfOrderUntil: string | null;
}

/**
 * Reservations: create, change, move through their statuses, list for the
 * grid. The exclusion constraint is the guarantee against double booking;
 * the overlap query before each write exists only to name the booking in the
 * way, and the constraint still catches the race the query cannot see.
 */
@Injectable()
export class ReservationsService {
  constructor(
    private readonly tenant: TenantContextService,
    private readonly rates: RatesService,
    private readonly guests: GuestsService,
    private readonly payments: PaymentsService,
    private readonly housekeeping: HousekeepingService,
  ) {}

  private q<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.tenant.getManager().query(sql, params).then(rowsOf<T>);
  }

  // ---- reads ----

  async list(dto: ListReservationsDto) {
    this.dates(dto.from, dto.to, 'The range');
    const rows = await this.q(
      `SELECT ${COLS} FROM ${FROM}
        WHERE r.property_id = $1 AND r.stay && daterange($2::date, $3::date, '[)')
          AND ($4::boolean OR r.status NOT IN ('cancelled','no_show'))
        ORDER BY r.check_in, rm.sort_order, rm.name`,
      [dto.propertyId, dto.from, dto.to, dto.includeCancelled === 'true'],
    );
    return rows.map(present);
  }

  async get(id: string) {
    const [row] = await this.q(`SELECT ${COLS}, r.quote FROM ${FROM} WHERE r.id = $1`, [id]);
    if (!row) throw new NotFoundException('Reservation not found');
    const events = await this.q(
      `SELECT e.kind, e.from_status AS "fromStatus", e.to_status AS "toStatus", e.note, e.created_at AS "at",
              u.name AS "actor"
         FROM reservation_events e LEFT JOIN users u ON u.id = e.actor_user_id
        WHERE e.reservation_id = $1 ORDER BY e.created_at, e.id`,
      [id],
    );
    return { ...present(row), events };
  }

  /** Every room of the property with whether it is free for the nights asked. */
  async availability(dto: AvailabilityDto) {
    this.dates(dto.checkIn, dto.checkOut);
    await this.expireHolds();
    return this.q(
      `SELECT rm.id, rm.name, rm.room_type_id AS "roomTypeId", rt.name AS "roomTypeName", rm.active,
              rm.hk_status AS "hkStatus",
              (rm.hk_status = 'out_of_order' AND (rm.out_of_order_until IS NULL OR $2::date < rm.out_of_order_until)) AS "outOfOrder",
              rm.out_of_order_reason AS "outOfOrderReason",
              -- Free means sellable: nobody in it and not out of service for the arrival (outOfOrderProblem).
              NOT EXISTS (SELECT 1 FROM reservations r
                           WHERE r.room_id = rm.id AND r.status IN ${ACTIVE_SQL}
                             AND r.stay && daterange($2::date, $3::date, '[)'))
                AND NOT (rm.hk_status = 'out_of_order' AND (rm.out_of_order_until IS NULL OR $2::date < rm.out_of_order_until)) AS "free"
         FROM rooms rm JOIN room_types rt ON rt.id = rm.room_type_id
        WHERE rm.property_id = $1 AND rm.deleted_at IS NULL
        ORDER BY rt.sort_order, rm.sort_order, rm.name`,
      [dto.propertyId, dto.checkIn, dto.checkOut],
    );
  }

  // ---- writes ----

  /**
   * `opts` is for callers inside the API only (the booking site): a hold
   * measured in minutes rather than hours, the guest browser's request key,
   * and the note on the first history line.
   */
  async create(dto: CreateReservationDto, opts: { holdMinutes?: number; requestKey?: string; note?: string } = {}) {
    const vendorId = this.vendor();
    const status: InitialStatus = dto.status ?? 'confirmed';
    this.dates(dto.checkIn, dto.checkOut);
    const room = await this.room(dto.roomId);
    const children = dto.children ?? 0;
    this.occupancy(room, dto.adults, children);
    if (isActive(status) && !room.active) throw new BadRequestException(`${room.name} is off sale. Put it on sale first, or choose another room.`);
    if (isActive(status)) this.inService(room, dto.checkIn);
    const today = todayIn(room.timezone);
    if (dto.checkIn < today && status !== 'enquiry') throw new BadRequestException('Arrival is in the past.');

    const { totalCents, quote } = await this.price({
      roomTypeId: room.roomTypeId, ratePlanId: dto.ratePlanId, checkIn: dto.checkIn, checkOut: dto.checkOut,
      adults: dto.adults, children, totalCents: dto.totalCents, override: dto.override, strict: status !== 'enquiry',
    });

    if (isActive(status)) {
      await this.expireHolds();
      await this.assertFree(room, dto.checkIn, dto.checkOut);
    }
    const reference = await this.newReference(room.propertyName);
    const holdMinutes = opts.holdMinutes ?? (dto.holdHours ?? DEFAULT_HOLD_HOURS) * 60;
    const guestEmail = this.email(dto.guestEmail);
    const guestPhone = this.phone(dto.guestPhone);
    const guestId = await this.guests.forBooking({ guestId: dto.guestId, name: dto.guestName, email: guestEmail, phone: guestPhone });

    const [row] = await this.guarded(room, dto.checkIn, dto.checkOut, () => this.q(
      `INSERT INTO reservations (vendor_id, property_id, room_id, room_type_id, rate_plan_id, reference, status,
                                 check_in, check_out, adults, children, guest_name, guest_email, guest_phone, notes,
                                 source, total_cents, quote, hold_expires_at, confirmed_at, created_by, guest_id, request_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::date, $9::date, $10, $11, $12, $13, $14, $15, $16, $17, $18::jsonb,
               CASE WHEN $7 = 'hold' THEN now() + make_interval(mins => $19::int) END,
               CASE WHEN $7 = 'confirmed' THEN now() END, $20, $21, $22)
       RETURNING id`,
      [vendorId, room.propertyId, room.id, room.roomTypeId, dto.ratePlanId ?? null, reference, status, dto.checkIn,
        dto.checkOut, dto.adults, children, dto.guestName.trim(), guestEmail, guestPhone,
        blankToNull(dto.notes), dto.source ?? 'direct', totalCents, quote ? JSON.stringify(quote) : null, holdMinutes,
        this.userId(), guestId, opts.requestKey ?? null],
    ));
    await this.event(row.id, { kind: 'status', from: null, to: status, note: opts.note ?? (dto.override ? 'Sold with restrictions overridden' : null) });
    if (dto.payments?.length) {
      if (status === 'enquiry') throw new BadRequestException('An enquiry takes no payments. Hold or confirm it first.');
      // In the same transaction: a booking whose deposit could not be asked
      // for is not saved half-done.
      for (const purpose of dto.payments) await this.payments.request(row.id, { purpose });
    }
    return this.get(row.id);
  }

  async update(id: string, dto: UpdateReservationDto) {
    const cur = await this.current(id);
    const guestId = dto.guestId
      ? await this.guests.forBooking({ guestId: dto.guestId, name: cur.guestName, email: null, phone: null })
      : cur.guestId;
    const [row] = await this.q(
      `UPDATE reservations SET guest_name = $2, guest_email = $3, guest_phone = $4, notes = $5, source = $6, guest_id = $7,
              updated_at = now()
        WHERE id = $1 RETURNING id`,
      [id, dto.guestName?.trim() ?? cur.guestName,
        dto.guestEmail !== undefined ? this.email(dto.guestEmail) : cur.guestEmail,
        dto.guestPhone !== undefined ? this.phone(dto.guestPhone) : cur.guestPhone,
        dto.notes !== undefined ? blankToNull(dto.notes) : cur.notes, dto.source ?? cur.source, guestId],
    );
    return this.get(row.id);
  }

  /** Move rooms or nights, or change the party, re-pricing unless told otherwise. */
  async change(id: string, dto: ChangeStayDto) {
    const cur = await this.current(id);
    const checkIn = dto.checkIn ?? cur.checkIn;
    const checkOut = dto.checkOut ?? cur.checkOut;
    const adults = dto.adults ?? cur.adults;
    const children = dto.children ?? cur.children;
    const problem = changeProblem(cur.status, { checkIn: checkIn !== cur.checkIn });
    if (problem) throw new BadRequestException(problem);
    this.dates(checkIn, checkOut);

    const room = await this.room(dto.roomId ?? cur.roomId);
    if (room.propertyId !== cur.propertyId) throw new BadRequestException('A reservation can only move to a room in its own property.');
    this.occupancy(room, adults, children);
    if (room.id !== cur.roomId && isActive(cur.status) && !room.active) throw new BadRequestException(`${room.name} is off sale.`);
    // A guest already in a room that has since gone out of order may still
    // extend; moving into one, or a later arrival into one, may not.
    if (isActive(cur.status) && (room.id !== cur.roomId || (checkIn !== cur.checkIn && cur.status !== 'checked_in'))) {
      this.inService(room, checkIn);
    }

    const nothingChanged = room.id === cur.roomId && checkIn === cur.checkIn && checkOut === cur.checkOut
      && adults === cur.adults && children === cur.children && dto.totalCents === undefined;
    if (nothingChanged) return this.get(id);

    // A room swap within the same type for the house's convenience keeps the
    // price; anything that changes what was sold is quoted again.
    const sameSale = room.roomTypeId === cur.roomTypeId && checkIn === cur.checkIn && checkOut === cur.checkOut
      && adults === cur.adults && children === cur.children;
    let totalCents = Number(cur.totalCents);
    let quote: Quote | null = cur.quote ?? null;
    if (dto.totalCents !== undefined || (!dto.keepPrice && !sameSale)) {
      const priced = await this.price({
        roomTypeId: room.roomTypeId, ratePlanId: cur.ratePlanId ?? undefined, checkIn, checkOut, adults, children,
        totalCents: dto.totalCents, override: dto.override, strict: cur.status !== 'enquiry' && cur.status !== 'checked_in',
        keepWhenNoPlan: totalCents,
      });
      totalCents = priced.totalCents;
      quote = priced.quote;
    }

    if (isActive(cur.status)) {
      await this.expireHolds();
      await this.assertFree(room, checkIn, checkOut, id);
    }
    await this.guarded(room, checkIn, checkOut, () => this.q(
      `UPDATE reservations SET room_id = $2, room_type_id = $3, check_in = $4::date, check_out = $5::date, adults = $6,
              children = $7, total_cents = $8, quote = $9::jsonb, updated_at = now()
        WHERE id = $1`,
      [id, room.id, room.roomTypeId, checkIn, checkOut, adults, children, totalCents, quote ? JSON.stringify(quote) : null],
    ));
    const what = [
      room.id !== cur.roomId ? `room ${cur.roomName} → ${room.name}` : '',
      checkIn !== cur.checkIn || checkOut !== cur.checkOut
        ? `${formatDate(cur.checkIn)}–${formatDate(cur.checkOut)} → ${formatDate(checkIn)}–${formatDate(checkOut)}` : '',
      adults !== cur.adults || children !== cur.children ? `party ${cur.adults}+${cur.children} → ${adults}+${children}` : '',
      totalCents !== Number(cur.totalCents) ? `total ${Number(cur.totalCents)} → ${totalCents} cents` : '',
    ].filter(Boolean).join('; ');
    await this.event(id, { kind: 'change', from: cur.status, to: cur.status, note: what || null });
    return this.get(id);
  }

  async setStatus(id: string, dto: StatusDto) {
    const cur = await this.current(id);
    const room = await this.room(cur.roomId, true);
    const today = todayIn(room.timezone);
    const problem = transitionProblem(cur.status, dto.to, { checkIn: cur.checkIn, checkOut: cur.checkOut, today });
    if (problem) throw new BadRequestException(problem);

    // An enquiry that starts holding the room must find it free.
    if (!isActive(cur.status) && isActive(dto.to)) {
      if (cur.checkIn < today) throw new BadRequestException('Arrival is in the past.');
      if (!room.active) throw new BadRequestException(`${room.name} is off sale.`);
      this.inService(room, cur.checkIn);
      await this.expireHolds();
      await this.assertFree(room, cur.checkIn, cur.checkOut, id);
    }
    const hours = dto.holdHours ?? DEFAULT_HOLD_HOURS;
    await this.guarded(room, cur.checkIn, cur.checkOut, () => this.q(
      `UPDATE reservations SET status = $2, updated_at = now(),
              hold_expires_at = CASE WHEN $2 = 'hold' THEN now() + make_interval(hours => $3::int) ELSE NULL END,
              confirmed_at = CASE WHEN $2 = 'confirmed' THEN now() ELSE confirmed_at END,
              checked_in_at = CASE WHEN $2 = 'checked_in' THEN now() ELSE checked_in_at END,
              checked_out_at = CASE WHEN $2 = 'checked_out' THEN now() ELSE checked_out_at END,
              cancelled_at = CASE WHEN $2 = 'cancelled' THEN now() ELSE cancelled_at END,
              cancellation_reason = CASE WHEN $2 = 'cancelled' THEN $4 ELSE cancellation_reason END
        WHERE id = $1`,
      [id, dto.to, hours, blankToNull(dto.reason)],
    ));
    await this.event(id, { kind: 'status', from: cur.status, to: dto.to, note: blankToNull(dto.reason) });
    const warnings = await this.payments.onReservationStatus(id, dto.to, { releaseHolds: dto.releaseHolds !== false });
    // The room's housekeeping follows the guest: dirty with a departure clean
    // due once they leave; a warning, not a refusal, if they are shown into a
    // room housekeeping has not passed (the desk may know better).
    if (dto.to === 'checked_out') await this.housekeeping.onDeparture(id, cur.roomId);
    if (dto.to === 'checked_in') {
      const w = await this.housekeeping.arrivalWarning(cur.roomId);
      if (w) warnings.push(w);
    }
    return { ...(await this.get(id)), warnings };
  }

  // ---- helpers ----

  /** Lapse overdue holds now rather than waiting for the next sweep, so a dead hold never blocks a sale. */
  private async expireHolds() {
    await this.q(`SELECT expire_holds()`);
  }

  private async current(id: string) {
    const [row] = await this.q(`SELECT ${COLS}, r.quote FROM ${FROM} WHERE r.id = $1 FOR UPDATE OF r`, [id]);
    if (!row) throw new NotFoundException('Reservation not found');
    return row as any;
  }

  private async room(id: string, includeDeleted = false): Promise<RoomRow> {
    const [r] = await this.q<RoomRow>(
      `SELECT rm.id, rm.name, rm.property_id AS "propertyId", rm.room_type_id AS "roomTypeId", rm.active,
              rt.max_occupancy AS "maxOccupancy", p.name AS "propertyName", p.timezone,
              rm.hk_status AS "hkStatus", to_char(rm.out_of_order_until, 'YYYY-MM-DD') AS "outOfOrderUntil"
         FROM rooms rm JOIN room_types rt ON rt.id = rm.room_type_id JOIN properties p ON p.id = rm.property_id
        WHERE rm.id = $1 AND ($2::boolean OR rm.deleted_at IS NULL)`,
      [id, includeDeleted],
    );
    if (!r) throw new NotFoundException('Room not found');
    return r;
  }

  /** An out-of-order room is not sold until it is back (outOfOrderUntil is the first night back). */
  private inService(room: RoomRow, checkIn: string) {
    const problem = outOfOrderProblem(room, checkIn);
    if (problem) throw new BadRequestException(problem);
  }

  private occupancy(room: RoomRow, adults: number, children: number) {
    if (adults + children > room.maxOccupancy) {
      throw new BadRequestException(`${room.name} sleeps at most ${room.maxOccupancy}.`);
    }
  }

  private dates(a: string, b: string, what = 'The stay') {
    if (parseDate(a) === null || parseDate(b) === null) throw new BadRequestException('Dates must be real calendar dates.');
    const n = nightsBetween(a, b);
    if (n < 1) throw new BadRequestException(`${what} must end after it starts.`);
    if (n > MAX_NIGHTS) throw new BadRequestException(`${what} can be at most ${MAX_NIGHTS} nights.`);
  }

  /**
   * The price of the stay. With a rate plan it is quoted, and a stay the
   * quote refuses is refused unless an owner or manager overrides. Without a
   * plan an active booking needs a price someone with authority set.
   */
  private async price(i: {
    roomTypeId: string; ratePlanId?: string; checkIn: string; checkOut: string; adults: number; children: number;
    totalCents?: number; override?: boolean; strict: boolean; keepWhenNoPlan?: number;
  }): Promise<{ totalCents: number; quote: Quote | null }> {
    const canSetPrice = this.roles().some((r) => PRICE_SETTERS.includes(r));
    if ((i.totalCents !== undefined || i.override) && !canSetPrice) {
      throw new ForbiddenException('Only an owner or manager can set a price or override rate restrictions.');
    }
    if (!i.ratePlanId) {
      if (i.totalCents !== undefined) return { totalCents: i.totalCents, quote: null };
      if (i.keepWhenNoPlan !== undefined) return { totalCents: i.keepWhenNoPlan, quote: null };
      if (i.strict) throw new BadRequestException('Choose a rate plan, or have an owner or manager set the price.');
      return { totalCents: 0, quote: null };
    }
    const { quotes } = await this.rates.quote({
      roomTypeId: i.roomTypeId, ratePlanId: i.ratePlanId, checkIn: i.checkIn, checkOut: i.checkOut,
      adults: i.adults, children: i.children,
    });
    const quote = quotes[0];
    // The arrival-in-the-past check belongs to create and status changes,
    // which know whether the stay has started; a guest in house extending
    // their stay is not "arriving in the past".
    const problems = quote.problems.filter((p) => p !== 'Arrival is in the past.');
    if (problems.length && i.strict && !i.override) throw new BadRequestException(problems);
    if (!quote.nights.length && i.totalCents === undefined && i.strict) throw new BadRequestException(problems);
    return { totalCents: i.totalCents ?? quote.totalCents, quote };
  }

  private async assertFree(room: RoomRow, checkIn: string, checkOut: string, exceptId?: string) {
    const [hit] = await this.q(
      `SELECT reference, guest_name AS "guestName", status FROM reservations
        WHERE room_id = $1 AND status IN ${ACTIVE_SQL} AND stay && daterange($2::date, $3::date, '[)')
          AND ($4::uuid IS NULL OR id <> $4::uuid)
        ORDER BY check_in LIMIT 1`,
      [room.id, checkIn, checkOut, exceptId ?? null],
    );
    if (hit) {
      throw new ConflictException(
        `${room.name} is already ${STATUS_LABELS[hit.status as ReservationStatus].toLowerCase()} for some of those nights (${hit.reference}, ${hit.guestName}).`,
      );
    }
  }

  /**
   * Runs a write that the exclusion constraint may refuse. A savepoint keeps
   * the request transaction usable, and the refusal becomes a 409 a person
   * can act on rather than a 500.
   */
  private async guarded<T>(room: RoomRow, checkIn: string, checkOut: string, write: () => Promise<T>): Promise<T> {
    await this.q('SAVEPOINT reservation_write');
    try {
      const out = await write();
      await this.q('RELEASE SAVEPOINT reservation_write');
      return out;
    } catch (e: any) {
      await this.q('ROLLBACK TO SAVEPOINT reservation_write');
      if (e?.code === '23P01') {
        throw new ConflictException(`${room.name} was just booked for some of ${formatDate(checkIn)} to ${formatDate(checkOut)}. Choose other nights or another room.`);
      }
      throw e;
    }
  }

  private async newReference(propertyName: string): Promise<string> {
    for (let i = 0; i < 8; i++) {
      const ref = makeReference(propertyName);
      const [hit] = await this.q(`SELECT 1 FROM reservations WHERE reference = $1`, [ref]);
      if (!hit) return ref;
    }
    throw new ConflictException('Could not allocate a booking reference. Try again.');
  }

  private event(reservationId: string, e: { kind: 'status' | 'change'; from: string | null; to: string | null; note: string | null }) {
    return this.q(
      `INSERT INTO reservation_events (vendor_id, reservation_id, kind, from_status, to_status, actor_user_id, note)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [this.vendor(), reservationId, e.kind, e.from, e.to, this.userId(), e.note],
    );
  }

  private vendor(): string {
    const v = this.tenant.vendorId;
    if (!v) throw new BadRequestException('Sign in to a property to manage its reservations.');
    return v;
  }

  private userId(): string | null {
    return this.tenant.get()?.userId ?? null;
  }

  private roles(): string[] {
    return this.tenant.get()?.roles ?? [];
  }

  private email(raw: string | null | undefined): string | null {
    const t = blankToNull(raw);
    return t ? t.toLowerCase() : null;
  }

  private phone(raw: string | null | undefined): string | null {
    const t = blankToNull(raw);
    if (!t) return null;
    const e = toE164(t);
    if (!e || !isE164(e)) throw new BadRequestException('That phone number does not look right.');
    return e;
  }
}

function blankToNull(s: string | null | undefined): string | null {
  const t = (s ?? '').trim();
  return t ? t : null;
}
