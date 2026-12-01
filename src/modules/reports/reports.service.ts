import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantContextService } from '@common/tenancy/tenant-context.service';
import { rowsOf } from '@common/database/rows';
import { todayIn } from '../rates/rates.service';
import { addDays } from '../rates/quote.engine';
import {
  bySource, lastYear, nightly, OutOfOrderSpan, pace, rangeProblem, ReportRoom, ReportStay, totals,
} from './report.rules';
import { PaceDto, ReportRangeDto } from './reports.dto';

/**
 * Occupancy, ADR, RevPAR, channel mix and booking pace. The SQL only
 * gathers rooms, stays and out-of-order history; every number is worked out
 * by the pure report.rules, so the definitions live in one tested place.
 * Dates are the property's own: a timestamp becomes a day in its timezone.
 */
@Injectable()
export class ReportsService {
  constructor(private readonly tenant: TenantContextService) {}

  private q<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.tenant.getManager().query(sql, params).then(rowsOf<T>);
  }

  async performance(dto: ReportRangeDto) {
    this.range(dto.from, dto.to);
    const p = await this.property(dto.propertyId);
    const rooms = await this.rooms(p);
    const stays = await this.stays(p, dto.from, dto.to);
    const outOfOrder = await this.outOfOrder(p, dto.from, dto.to);
    const levy = Number(p.tourismLevyBps);
    const rows = nightly({ from: dto.from, to: dto.to, rooms, stays, outOfOrder, tourismLevyBps: levy });
    const types = await this.q(`SELECT id, name FROM room_types WHERE property_id = $1 ORDER BY sort_order, name`, [p.id]);
    return {
      property: { id: p.id, name: p.name, today: todayIn(p.timezone) },
      from: dto.from, to: dto.to,
      totals: totals(rows),
      nights: rows,
      byRoomType: types.map((t) => ({
        roomTypeId: t.id, name: t.name,
        ...totals(nightly({ from: dto.from, to: dto.to, rooms, stays, outOfOrder, tourismLevyBps: levy, roomTypeId: t.id })),
      })).filter((t) => t.availableNights > 0 || t.soldNights > 0),
      bySource: bySource({ from: dto.from, to: dto.to, stays, tourismLevyBps: levy, roomIds: new Set(rooms.map((r) => r.id)) }),
    };
  }

  async pace(dto: PaceDto) {
    this.range(dto.from, dto.to);
    const p = await this.property(dto.propertyId);
    const today = todayIn(p.timezone);
    const lead = dto.lead ?? 90;
    const levy = Number(p.tourismLevyBps);
    const roomIds = new Set((await this.rooms(p)).map((r) => r.id));
    const ly = { from: lastYear(dto.from), to: lastYear(dto.to) };
    const now = pace({ from: dto.from, to: dto.to, stays: await this.stays(p, dto.from, dto.to), tourismLevyBps: levy, lead, today, roomIds });
    // Last year's curve runs to the same point before its window as this year's has reached.
    const reached = now.length ? now[now.length - 1].daysBefore : lead;
    const before = pace({
      from: ly.from, to: ly.to, stays: await this.stays(p, ly.from, ly.to), tourismLevyBps: levy, lead, today: addDays(ly.from, -reached), roomIds,
    });
    const lyAt = new Map(before.map((x) => [x.daysBefore, x]));
    const points = now.map((x) => ({
      ...x, lastYearRoomNights: lyAt.get(x.daysBefore)?.roomNights ?? 0, lastYearRevenueCents: lyAt.get(x.daysBefore)?.revenueCents ?? 0,
    }));
    const last = points[points.length - 1];
    const weekAgo = points.find((x) => x.daysBefore === (last?.daysBefore ?? 0) + 7);
    return {
      property: { id: p.id, name: p.name, today },
      from: dto.from, to: dto.to, lastYear: ly, lead,
      points,
      onBooks: last ? { roomNights: last.roomNights, revenueCents: last.revenueCents, lastYearRoomNights: last.lastYearRoomNights, lastYearRevenueCents: last.lastYearRevenueCents } : null,
      // Room nights picked up in the last seven days.
      pickup7: last && weekAgo ? last.roomNights - weekAgo.roomNights : null,
    };
  }

  private range(from: string, to: string) {
    const problem = rangeProblem(from, to);
    if (problem) throw new BadRequestException(problem);
  }

  private async property(id: string) {
    const [p] = await this.q(
      `SELECT id, name, timezone, tourism_levy_bps AS "tourismLevyBps" FROM properties WHERE id = $1 AND deleted_at IS NULL`, [id],
    );
    if (!p) throw new NotFoundException('Property not found');
    return p;
  }

  private rooms(p: { id: string; timezone: string }): Promise<ReportRoom[]> {
    return this.q<ReportRoom>(
      `SELECT id, room_type_id AS "roomTypeId",
              CASE WHEN deleted_at IS NOT NULL THEN to_char(timezone($2, deleted_at), 'YYYY-MM-DD') END AS "deletedOn"
         FROM rooms WHERE property_id = $1`,
      [p.id, p.timezone],
    );
  }

  private async stays(p: { id: string; timezone: string }, from: string, to: string): Promise<ReportStay[]> {
    const rows = await this.q(
      `SELECT id, room_id AS "roomId", room_type_id AS "roomTypeId", status, source,
              to_char(check_in, 'YYYY-MM-DD') AS "checkIn", to_char(check_out, 'YYYY-MM-DD') AS "checkOut",
              total_cents AS "totalCents", quote,
              CASE WHEN confirmed_at IS NOT NULL THEN to_char(timezone($4, confirmed_at), 'YYYY-MM-DD')
                   WHEN status IN ('checked_in','checked_out','no_show') THEN to_char(timezone($4, created_at), 'YYYY-MM-DD') END AS "bookedOn",
              CASE WHEN status = 'cancelled' AND cancelled_at IS NOT NULL THEN to_char(timezone($4, cancelled_at), 'YYYY-MM-DD') END AS "cancelledOn"
         FROM reservations
        WHERE property_id = $1 AND stay && daterange($2::date, $3::date, '[)') AND status <> 'enquiry'`,
      [p.id, from, to, p.timezone],
    );
    return rows.map((r) => ({ ...r, totalCents: Number(r.totalCents) }));
  }

  /**
   * Out-of-order spans from the rooms' status history: each move into
   * out_of_order lasts until the room's next move. A room taken out at
   * 15:00 is out for that night; one back by 11:00 is sellable that night.
   */
  private async outOfOrder(p: { id: string; timezone: string }, from: string, to: string): Promise<OutOfOrderSpan[]> {
    return this.q<OutOfOrderSpan>(
      `SELECT "roomId", "from", "to" FROM (
         SELECT room_id AS "roomId", to_status,
                to_char(timezone($2, created_at), 'YYYY-MM-DD') AS "from",
                to_char(timezone($2, lead(created_at) OVER (PARTITION BY room_id ORDER BY created_at, id)), 'YYYY-MM-DD') AS "to"
           FROM room_status_events WHERE property_id = $1
       ) e
       WHERE to_status = 'out_of_order' AND "from" < $4 AND ("to" IS NULL OR "to" > $3)`,
      [p.id, p.timezone, from, to],
    );
  }
}
