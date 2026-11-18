import { Injectable, NotFoundException } from '@nestjs/common';
import { TenantContextService } from '@common/tenancy/tenant-context.service';
import { rowsOf } from '@common/database/rows';
import { todayIn } from '../rates/rates.service';
import { guestMoments, needsYou, tiles, TodayOccasion, TodayStay } from './today.rules';

/**
 * One read for the Today screen. Every number is computed from the same rows
 * by the pure rules, so the tiles, the "needs you" list and the guest moments
 * can never disagree with each other.
 */
@Injectable()
export class TodayService {
  constructor(private readonly tenant: TenantContextService) {}

  private q<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.tenant.getManager().query(sql, params).then(rowsOf<T>);
  }

  async forProperty(propertyId: string, now = new Date()) {
    const [property] = await this.q(`SELECT id, name, timezone FROM properties WHERE id = $1`, [propertyId]);
    if (!property) throw new NotFoundException('Property not found');
    const today = todayIn(property.timezone);

    // A lapsed hold is not something that needs anyone; clear it before counting.
    await this.q(`SELECT expire_holds()`);
    const stays = await this.q<TodayStay>(
      `SELECT r.id, r.reference, r.status, to_char(r.check_in, 'YYYY-MM-DD') AS "checkIn",
              to_char(r.check_out, 'YYYY-MM-DD') AS "checkOut", r.guest_name AS "guestName", r.guest_id AS "guestId",
              rm.name AS "roomName", r.adults, r.children, r.hold_expires_at AS "holdExpiresAt", COALESCE(g.vip, false) AS "vip"
         FROM reservations r JOIN rooms rm ON rm.id = r.room_id LEFT JOIN guests g ON g.id = r.guest_id
        WHERE r.property_id = $1 AND r.status NOT IN ('cancelled','no_show')
          AND ((r.check_in <= $2::date + 7 AND r.check_out >= $2::date)
               OR r.status = 'checked_in'
               OR (r.status = 'confirmed' AND r.check_in < $2::date AND r.check_in >= $2::date - 30)
               OR (r.status IN ('enquiry','hold') AND r.check_in >= $2::date AND r.check_in < $2::date + 120))
        ORDER BY r.check_in, rm.sort_order, rm.name
        LIMIT 1000`,
      [propertyId, today],
    );
    const normalised = stays.map((s) => ({
      ...s,
      holdExpiresAt: s.holdExpiresAt ? new Date(s.holdExpiresAt as any).toISOString() : null,
    }));
    const [{ n: sellable }] = await this.q(
      `SELECT count(*)::int AS n FROM rooms WHERE property_id = $1 AND active AND deleted_at IS NULL`, [propertyId],
    );
    const guestIds = [...new Set(normalised.map((s) => s.guestId).filter(Boolean))];
    const occasions = guestIds.length
      ? await this.q<TodayOccasion>(
        `SELECT guest_id AS "guestId", kind, month, day, year, note FROM guest_occasions WHERE guest_id = ANY($1::uuid[])`,
        [guestIds],
      )
      : [];

    const attention = needsYou(normalised, today, now);
    const summary = tiles(normalised, sellable, today, attention.length);
    const pick = (f: (s: TodayStay) => boolean) => normalised.filter(f).map((s) => ({
      id: s.id, reference: s.reference, status: s.status, guestName: s.guestName, guestId: s.guestId, roomName: s.roomName,
      checkIn: s.checkIn, checkOut: s.checkOut, adults: s.adults, children: s.children, vip: s.vip,
    }));
    return {
      property: { id: property.id, name: property.name, timezone: property.timezone },
      today,
      tiles: summary,
      needsYou: attention,
      moments: guestMoments(normalised, occasions, today),
      arrivals: pick((s) => s.checkIn === today && s.status !== 'enquiry'),
      departures: pick((s) => s.checkOut === today && ['confirmed', 'checked_in', 'checked_out'].includes(s.status)),
    };
  }
}
