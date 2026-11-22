import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantContextService } from '@common/tenancy/tenant-context.service';
import { rowsOf } from '@common/database/rows';
import { todayIn } from '../rates/rates.service';
import {
  boardRows, boardSummary, BoardRoomIn, BoardStayIn, BoardTaskIn, BoardTicketIn, CLEANERS, DAILY_TASK_KINDS,
  INSPECTORS, isReady, OPEN_TICKET_STATUSES, REPAIRERS, ROOM_STATUS_LABELS, RoomStatus, roomTransitionProblem,
  TaskKind, taskTransitionProblem, ticketTransitionProblem,
} from './housekeeping.rules';
import {
  BoardQuery, CreateTaskDto, CreateTicketDto, RoomStatusDto, TicketsQuery, UpdateTaskDto, UpdateTicketDto,
} from './housekeeping.dto';

const blankToNull = (s: string | null | undefined) => {
  if (s === undefined) return undefined;
  const t = (s ?? '').trim();
  return t ? t : null;
};

/** Cleaning tasks that leave a dirty room clean when they are done. */
const CLEANING: readonly TaskKind[] = ['departure_clean', 'deep_clean', 'stayover'];

const TASK_COLS = `t.id, t.room_id AS "roomId", t.kind, t.status, t.priority, to_char(t.due_date, 'YYYY-MM-DD') AS "dueDate",
  t.assigned_user_id AS "assignedUserId", u.name AS "assigneeName", t.note, t.reservation_id AS "reservationId",
  t.started_at AS "startedAt", t.completed_at AS "completedAt"`;
const TICKET_COLS = `k.id, k.property_id AS "propertyId", k.room_id AS "roomId", rm.name AS "roomName", k.title,
  k.description, k.priority, k.status, k.assigned_user_id AS "assignedUserId", au.name AS "assigneeName",
  k.takes_room_out_of_order AS "takesRoomOutOfOrder", ru.name AS "reportedBy", k.resolved_at AS "resolvedAt",
  k.resolution_note AS "resolutionNote", k.created_at AS "createdAt", k.updated_at AS "updatedAt"`;
const TICKET_FROM = `maintenance_tickets k
  LEFT JOIN rooms rm ON rm.id = k.room_id
  LEFT JOIN users au ON au.id = k.assigned_user_id
  LEFT JOIN users ru ON ru.id = k.reported_by`;

interface RoomRow {
  id: string; name: string; propertyId: string; timezone: string; hkStatus: RoomStatus;
  outOfOrderUntil: string | null; outOfOrderTicketId: string | null;
}

/**
 * Room status, housekeeping tasks and maintenance tickets. Every status change
 * is written with its history row in the same transaction, under the room's
 * row lock, so two people tapping at once cannot both "clean" one room.
 */
@Injectable()
export class HousekeepingService {
  constructor(private readonly tenant: TenantContextService) {}

  private q<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.tenant.getManager().query(sql, params).then(rowsOf<T>);
  }

  // ---- The board ----

  async board(dto: BoardQuery) {
    const [property] = await this.q(`SELECT id, name, timezone, check_in_time AS "checkInTime" FROM properties WHERE id = $1 AND deleted_at IS NULL`, [dto.propertyId]);
    if (!property) throw new NotFoundException('Property not found');
    const today = todayIn(property.timezone);
    const date = dto.date ?? today;

    const rooms = await this.q<BoardRoomIn>(
      `SELECT rm.id, rm.name, rm.floor, rt.name AS "roomTypeName", rm.active,
              (rt.sort_order * 100000 + rm.sort_order) AS "sortKey",
              rm.hk_status AS "hkStatus", rm.hk_status_at AS "hkStatusAt", rm.out_of_order_reason AS "outOfOrderReason",
              to_char(rm.out_of_order_until, 'YYYY-MM-DD') AS "outOfOrderUntil"
         FROM rooms rm JOIN room_types rt ON rt.id = rm.room_type_id
        WHERE rm.property_id = $1 AND rm.deleted_at IS NULL
        ORDER BY rt.sort_order, rm.sort_order, rm.name`,
      [dto.propertyId],
    );
    const stays = await this.q<BoardStayIn>(
      `SELECT r.id, r.room_id AS "roomId", r.status, to_char(r.check_in, 'YYYY-MM-DD') AS "checkIn",
              to_char(r.check_out, 'YYYY-MM-DD') AS "checkOut", r.adults, r.children, COALESCE(g.vip, false) AS "vip"
         FROM reservations r LEFT JOIN guests g ON g.id = r.guest_id
        WHERE r.property_id = $1 AND r.status IN ('hold','confirmed','checked_in','checked_out')
          AND r.check_in <= $2::date AND r.check_out >= $2::date`,
      [dto.propertyId, date],
    );
    // Open work whenever it was due, plus whatever was finished on the day, so
    // the board shows both what is left and what got done.
    const tasks = await this.q<BoardTaskIn>(
      `SELECT ${TASK_COLS} FROM housekeeping_tasks t LEFT JOIN users u ON u.id = t.assigned_user_id
        WHERE t.property_id = $1
          AND ((t.status IN ('open','in_progress') AND t.due_date <= $2::date) OR t.due_date = $2::date)
          AND t.status <> 'cancelled'
        ORDER BY t.priority DESC, t.due_date, t.created_at`,
      [dto.propertyId, date],
    );
    const tickets = await this.q<BoardTicketIn>(
      `SELECT k.id, k.room_id AS "roomId", k.title, k.priority, k.status FROM maintenance_tickets k
        WHERE k.property_id = $1 AND k.status IN ('open','in_progress','waiting')
        ORDER BY k.priority = 'urgent' DESC, k.created_at`,
      [dto.propertyId],
    );
    const normalised = rooms.map((r) => ({
      ...r, sortKey: Number(r.sortKey), hkStatusAt: new Date(r.hkStatusAt as any).toISOString(),
    }));
    const rows = boardRows(normalised, stays, tasks, tickets, date);
    return {
      property: { id: property.id, name: property.name, timezone: property.timezone, checkInTime: String(property.checkInTime).slice(0, 5) },
      today, date, summary: boardSummary(rows, tickets), rooms: rows,
      unassignedTickets: tickets.filter((t) => !t.roomId),
    };
  }

  /** People a task or ticket can be given to: the property's housekeeping and maintenance staff, and managers. */
  async staff() {
    return this.q(
      `SELECT u.id, u.name, u.email, m.role FROM memberships m JOIN users u ON u.id = m.user_id
        WHERE m.deleted_at IS NULL AND m.status = 'active'
          AND m.role IN ('housekeeping','maintenance','manager','vendor_owner')
        ORDER BY m.role, lower(coalesce(u.name, u.email))`,
    );
  }

  // ---- Room status ----

  async setRoomStatus(roomId: string, dto: RoomStatusDto) {
    const room = await this.lockRoom(roomId);
    const reason = blankToNull(dto.reason) ?? null;
    const problem = roomTransitionProblem(room.hkStatus, dto.to, this.roles(), { reason });
    if (problem) throw this.refusal(problem);
    const today = todayIn(room.timezone);
    let until: string | null = null;
    if (dto.to === 'out_of_order') {
      until = dto.until ?? null;
      if (until && until <= today) throw new BadRequestException('Back in service must be a later date than today.');
    }
    await this.move(room, dto.to, { reason, until });
    const warnings = dto.to === 'out_of_order' ? await this.bookingsInTheWay(room.id, today, until) : [];
    return { ...(await this.room(roomId)), warnings };
  }

  async roomHistory(roomId: string) {
    await this.room(roomId);
    return this.q(
      `SELECT e.id, e.from_status AS "from", e.to_status AS "to", e.reason, e.ticket_id AS "ticketId",
              e.reservation_id AS "reservationId", u.name AS "actor", e.created_at AS "at"
         FROM room_status_events e LEFT JOIN users u ON u.id = e.actor_user_id
        WHERE e.room_id = $1 ORDER BY e.created_at DESC, e.id LIMIT 100`,
      [roomId],
    );
  }

  /** Stayover service done for today: one tap on the board. */
  async serviced(roomId: string) {
    if (!this.roles().some((r) => CLEANERS.includes(r))) throw new ForbiddenException('Only housekeeping, a manager or the owner can record a service.');
    const room = await this.lockRoom(roomId);
    const today = todayIn(room.timezone);
    const [existing] = await this.q(
      `SELECT id, status FROM housekeeping_tasks
        WHERE room_id = $1 AND kind = 'stayover' AND due_date = $2::date AND status <> 'cancelled'`,
      [roomId, today],
    );
    if (existing?.status === 'done') return this.task(existing.id);
    if (existing) return this.updateTask(existing.id, { status: 'done' });
    const [row] = await this.q(
      `INSERT INTO housekeeping_tasks (vendor_id, property_id, room_id, kind, status, due_date, created_by, started_at, completed_at, completed_by)
       VALUES ($1, $2, $3, 'stayover', 'done', $4::date, $5, now(), now(), $5) RETURNING id`,
      [this.vendor(), room.propertyId, roomId, today, this.userId()],
    );
    if (room.hkStatus === 'dirty') await this.move(room, 'clean', { reason: 'Stayover service' });
    return this.task(row.id);
  }

  // ---- Hooks from reservations ----

  /**
   * A guest has checked out: the room is dirty and a departure clean is due
   * today. Out of order stays out of order. Idempotent, so a replayed
   * checkout adds nothing.
   */
  async onDeparture(reservationId: string, roomId: string) {
    const room = await this.lockRoom(roomId, true);
    const today = todayIn(room.timezone);
    if (room.hkStatus !== 'dirty' && room.hkStatus !== 'out_of_order') {
      await this.move(room, 'dirty', { reason: 'Guest checked out', reservationId });
    }
    await this.q(
      `INSERT INTO housekeeping_tasks (vendor_id, property_id, room_id, kind, due_date, reservation_id, created_by)
       VALUES ($1, $2, $3, 'departure_clean', $4::date, $5, $6)
       ON CONFLICT (room_id, kind, due_date) WHERE "status" <> 'cancelled' AND "kind" IN ('departure_clean','stayover','turndown')
       DO NOTHING`,
      [this.vendor(), room.propertyId, roomId, today, reservationId, this.userId()],
    );
  }

  /** Why showing a guest into this room now would embarrass the house, or null. Advisory: the desk decides. */
  async arrivalWarning(roomId: string): Promise<string | null> {
    const room = await this.room(roomId, true);
    if (room.hkStatus === 'out_of_order') return `${room.name} is out of order (${room.outOfOrderReason}).`;
    if (!isReady(room.hkStatus as RoomStatus)) return `${room.name} is marked ${ROOM_STATUS_LABELS[room.hkStatus as RoomStatus].toLowerCase()}. Check it with housekeeping.`;
    return null;
  }

  // ---- Tasks ----

  async createTask(dto: CreateTaskDto) {
    const room = await this.room(dto.roomId);
    const due = dto.dueDate ?? todayIn(room.timezone);
    const note = blankToNull(dto.note) ?? null;
    if (dto.kind === 'other' && !note) throw new BadRequestException('Say what needs doing.');
    if (DAILY_TASK_KINDS.includes(dto.kind)) {
      const [dup] = await this.q(
        `SELECT id FROM housekeeping_tasks WHERE room_id = $1 AND kind = $2 AND due_date = $3::date AND status <> 'cancelled'`,
        [dto.roomId, dto.kind, due],
      );
      if (dup) throw new BadRequestException(`${room.name} already has that task for ${due}.`);
    }
    const [row] = await this.q(
      `INSERT INTO housekeeping_tasks (vendor_id, property_id, room_id, kind, due_date, priority, assigned_user_id, note, created_by)
       VALUES ($1, $2, $3, $4, $5::date, $6, $7, $8, $9) RETURNING id`,
      [this.vendor(), room.propertyId, dto.roomId, dto.kind, due, dto.priority ?? 'normal',
        await this.assignee(dto.assignedUserId), note, this.userId()],
    );
    return this.task(row.id);
  }

  async updateTask(id: string, dto: UpdateTaskDto) {
    const [cur] = await this.q(`SELECT id, room_id AS "roomId", kind, status FROM housekeeping_tasks WHERE id = $1 FOR UPDATE`, [id]);
    if (!cur) throw new NotFoundException('Task not found');
    if (dto.status !== undefined && dto.status !== cur.status) {
      const problem = taskTransitionProblem(cur.status, dto.status);
      if (problem) throw new BadRequestException(problem);
    } else if (cur.status === 'done' || cur.status === 'cancelled') {
      throw new BadRequestException('A finished task cannot be changed.');
    }
    const assigned = dto.assignedUserId !== undefined ? await this.assignee(dto.assignedUserId) : undefined;
    const to = dto.status ?? cur.status;
    await this.q(
      `UPDATE housekeeping_tasks SET status = $2, updated_at = now(),
              priority = COALESCE($3, priority),
              assigned_user_id = CASE WHEN $4::boolean THEN $5::uuid ELSE assigned_user_id END,
              note = CASE WHEN $6::boolean THEN $7 ELSE note END,
              started_at = CASE WHEN $2 = 'in_progress' AND started_at IS NULL THEN now() ELSE started_at END,
              completed_at = CASE WHEN $2 = 'done' THEN now() ELSE NULL END,
              completed_by = CASE WHEN $2 = 'done' THEN $8::uuid ELSE NULL END
        WHERE id = $1`,
      [id, to, dto.priority ?? null, assigned !== undefined, assigned ?? null,
        dto.note !== undefined, blankToNull(dto.note) ?? null, this.userId()],
    );
    // Finishing the work moves the room on, when the person finishing it may.
    if (to === 'done' && cur.status !== 'done') {
      const room = await this.lockRoom(cur.roomId, true);
      const roles = this.roles();
      if (CLEANING.includes(cur.kind) && room.hkStatus === 'dirty' && roles.some((r) => CLEANERS.includes(r))) {
        await this.move(room, 'clean', { reason: `Task done: ${cur.kind.replace('_', ' ')}` });
      } else if (cur.kind === 'inspection' && room.hkStatus === 'clean' && roles.some((r) => INSPECTORS.includes(r))) {
        await this.move(room, 'inspected', { reason: 'Inspection task done' });
      }
    }
    return this.task(id);
  }

  async task(id: string) {
    const [row] = await this.q(
      `SELECT ${TASK_COLS}, rm.name AS "roomName", rm.hk_status AS "roomStatus"
         FROM housekeeping_tasks t JOIN rooms rm ON rm.id = t.room_id LEFT JOIN users u ON u.id = t.assigned_user_id
        WHERE t.id = $1`,
      [id],
    );
    if (!row) throw new NotFoundException('Task not found');
    return row;
  }

  // ---- Maintenance tickets ----

  async listTickets(dto: TicketsQuery) {
    return this.q(
      `SELECT ${TICKET_COLS} FROM ${TICKET_FROM}
        WHERE k.property_id = $1 AND ($2::boolean OR k.status IN ('open','in_progress','waiting'))
          AND ($3::uuid IS NULL OR k.room_id = $3::uuid)
        ORDER BY k.status IN ('resolved','cancelled'), k.priority = 'urgent' DESC, k.priority = 'low', k.created_at DESC
        LIMIT 300`,
      [dto.propertyId, dto.show === 'all', dto.roomId ?? null],
    );
  }

  async createTicket(dto: CreateTicketDto) {
    const title = blankToNull(dto.title);
    if (!title) throw new BadRequestException('Give the ticket a title.');
    const [property] = await this.q(`SELECT id FROM properties WHERE id = $1 AND deleted_at IS NULL`, [dto.propertyId]);
    if (!property) throw new NotFoundException('Property not found');
    let room: RoomRow | null = null;
    if (dto.roomId) {
      room = await this.lockRoom(dto.roomId);
      if (room.propertyId !== dto.propertyId) throw new BadRequestException('That room belongs to another property.');
    }
    if (dto.outOfOrder) {
      if (!room) throw new BadRequestException('Choose the room to take out of order.');
      if (!this.roles().some((r) => REPAIRERS.includes(r))) {
        throw new ForbiddenException('Only an owner, manager or maintenance can take a room out of order. Report the ticket without it.');
      }
      if (room.hkStatus === 'out_of_order') throw new BadRequestException(`${room.name} is already out of order.`);
    }
    const [row] = await this.q(
      `INSERT INTO maintenance_tickets (vendor_id, property_id, room_id, title, description, priority, assigned_user_id,
                                        takes_room_out_of_order, reported_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
      [this.vendor(), dto.propertyId, dto.roomId ?? null, title, blankToNull(dto.description) ?? null,
        dto.priority ?? 'normal', await this.assignee(dto.assignedUserId), !!dto.outOfOrder, this.userId()],
    );
    let warnings: string[] = [];
    if (dto.outOfOrder && room) {
      const today = todayIn(room.timezone);
      const until = dto.outOfOrderUntil ?? null;
      if (until && until <= today) throw new BadRequestException('Back in service must be a later date than today.');
      await this.move(room, 'out_of_order', { reason: title, until, ticketId: row.id });
      warnings = await this.bookingsInTheWay(room.id, today, until);
    }
    return { ...(await this.ticket(row.id)), warnings };
  }

  async updateTicket(id: string, dto: UpdateTicketDto) {
    const [cur] = await this.q(
      `SELECT id, room_id AS "roomId", status, takes_room_out_of_order AS "ooo" FROM maintenance_tickets WHERE id = $1 FOR UPDATE`, [id],
    );
    if (!cur) throw new NotFoundException('Ticket not found');
    const to = dto.status ?? cur.status;
    if (to !== cur.status) {
      const problem = ticketTransitionProblem(cur.status, to);
      if (problem) throw new BadRequestException(problem);
    }
    if (dto.title !== undefined && !blankToNull(dto.title)) throw new BadRequestException('A ticket needs a title.');
    const assigned = dto.assignedUserId !== undefined ? await this.assignee(dto.assignedUserId) : undefined;
    await this.q(
      `UPDATE maintenance_tickets SET status = $2, updated_at = now(),
              priority = COALESCE($3, priority),
              assigned_user_id = CASE WHEN $4::boolean THEN $5::uuid ELSE assigned_user_id END,
              title = COALESCE($6, title),
              description = CASE WHEN $7::boolean THEN $8 ELSE description END,
              resolution_note = CASE WHEN $9::boolean THEN $10 ELSE resolution_note END,
              resolved_at = CASE WHEN $2 = 'resolved' THEN COALESCE(resolved_at, now()) ELSE NULL END,
              resolved_by = CASE WHEN $2 = 'resolved' THEN COALESCE(resolved_by, $11::uuid) ELSE NULL END
        WHERE id = $1`,
      [id, to, dto.priority ?? null, assigned !== undefined, assigned ?? null, blankToNull(dto.title) ?? null,
        dto.description !== undefined, blankToNull(dto.description) ?? null,
        dto.resolutionNote !== undefined, blankToNull(dto.resolutionNote) ?? null, this.userId()],
    );
    // Closing the ticket that took the room out brings the room back, as
    // dirty: tradespeople have been in it. Another open ticket keeping it out
    // of service takes over instead.
    const closing = (to === 'resolved' || to === 'cancelled') && OPEN_TICKET_STATUSES.includes(cur.status);
    if (closing && cur.ooo && cur.roomId) {
      const room = await this.lockRoom(cur.roomId, true);
      if (room.hkStatus === 'out_of_order' && room.outOfOrderTicketId === id) {
        const [other] = await this.q(
          `SELECT id, title FROM maintenance_tickets
            WHERE room_id = $1 AND id <> $2 AND takes_room_out_of_order AND status IN ('open','in_progress','waiting')
            ORDER BY created_at LIMIT 1`,
          [cur.roomId, id],
        );
        if (other) {
          await this.q(`UPDATE rooms SET out_of_order_ticket_id = $2, out_of_order_reason = $3 WHERE id = $1`, [cur.roomId, other.id, other.title]);
        } else {
          await this.move(room, 'dirty', { reason: `Ticket ${to}: back in service`, ticketId: id });
        }
      }
    }
    return this.ticket(id);
  }

  async ticket(id: string) {
    const [row] = await this.q(`SELECT ${TICKET_COLS} FROM ${TICKET_FROM} WHERE k.id = $1`, [id]);
    if (!row) throw new NotFoundException('Ticket not found');
    return row;
  }

  // ---- helpers ----

  /** The one place a room's status changes: the column and its history row together. */
  private async move(
    room: RoomRow, to: RoomStatus,
    o: { reason?: string | null; until?: string | null; ticketId?: string; reservationId?: string } = {},
  ) {
    const ooo = to === 'out_of_order';
    await this.q(
      `UPDATE rooms SET hk_status = $2, hk_status_at = now(), hk_status_by = $3, updated_at = now(),
              out_of_order_reason = $4, out_of_order_until = $5::date, out_of_order_ticket_id = $6
        WHERE id = $1`,
      [room.id, to, this.userId(), ooo ? o.reason : null, ooo ? (o.until ?? null) : null, ooo ? (o.ticketId ?? null) : null],
    );
    await this.q(
      `INSERT INTO room_status_events (vendor_id, property_id, room_id, from_status, to_status, reason, ticket_id, reservation_id, actor_user_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [this.vendor(), room.propertyId, room.id, room.hkStatus, to, o.reason ?? null, o.ticketId ?? null,
        o.reservationId ?? null, this.userId()],
    );
    room.hkStatus = to;
  }

  /** Bookings that now sit in a room out of service: the desk has to move them. */
  private async bookingsInTheWay(roomId: string, today: string, until: string | null): Promise<string[]> {
    const rows = await this.q(
      `SELECT r.reference, r.guest_name AS "guestName", r.status, to_char(r.check_in, 'YYYY-MM-DD') AS "checkIn"
         FROM reservations r
        WHERE r.room_id = $1 AND r.status IN ('hold','confirmed','checked_in')
          AND r.stay && daterange($2::date, $3::date, '[)')
        ORDER BY r.check_in`,
      [roomId, today, until],
    );
    return rows.map((r) => r.status === 'checked_in'
      ? `${r.reference} (${r.guestName}) is in the room now.`
      : `${r.reference} (${r.guestName}) arrives ${r.checkIn}: move it to another room.`);
  }

  private async room(id: string, includeDeleted = false) {
    const [r] = await this.q(
      `SELECT rm.id, rm.name, rm.floor, rm.property_id AS "propertyId", p.timezone, rm.active,
              rm.hk_status AS "hkStatus", rm.hk_status_at AS "hkStatusAt", u.name AS "hkStatusBy",
              rm.out_of_order_reason AS "outOfOrderReason", to_char(rm.out_of_order_until, 'YYYY-MM-DD') AS "outOfOrderUntil",
              rm.out_of_order_ticket_id AS "outOfOrderTicketId"
         FROM rooms rm JOIN properties p ON p.id = rm.property_id LEFT JOIN users u ON u.id = rm.hk_status_by
        WHERE rm.id = $1 AND ($2::boolean OR rm.deleted_at IS NULL)`,
      [id, includeDeleted],
    );
    if (!r) throw new NotFoundException('Room not found');
    return r;
  }

  private async lockRoom(id: string, includeDeleted = false): Promise<RoomRow> {
    const [r] = await this.q<RoomRow>(
      `SELECT rm.id, rm.name, rm.property_id AS "propertyId", p.timezone, rm.hk_status AS "hkStatus",
              to_char(rm.out_of_order_until, 'YYYY-MM-DD') AS "outOfOrderUntil", rm.out_of_order_ticket_id AS "outOfOrderTicketId"
         FROM rooms rm JOIN properties p ON p.id = rm.property_id
        WHERE rm.id = $1 AND ($2::boolean OR rm.deleted_at IS NULL)
          FOR UPDATE OF rm`,
      [id, includeDeleted],
    );
    if (!r) throw new NotFoundException('Room not found');
    return r;
  }

  /** The foreign key refuses a non-member too; this says so in words. */
  private async assignee(userId: string | null | undefined): Promise<string | null> {
    if (!userId) return null;
    const [m] = await this.q(`SELECT 1 FROM memberships WHERE user_id = $1 AND deleted_at IS NULL AND status = 'active'`, [userId]);
    if (!m) throw new BadRequestException('That person does not work here.');
    return userId;
  }

  /** Role problems are 403s; everything else the rules refuse is a 400. */
  private refusal(problem: string) {
    return problem.startsWith('Only ') ? new ForbiddenException(problem) : new BadRequestException(problem);
  }

  private vendor(): string {
    const v = this.tenant.vendorId;
    if (!v) throw new BadRequestException('Sign in to a property first.');
    return v;
  }

  private userId(): string | null {
    return this.tenant.get()?.userId ?? null;
  }

  private roles(): string[] {
    return this.tenant.get()?.roles ?? [];
  }
}
