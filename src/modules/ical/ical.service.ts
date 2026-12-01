import {
  BadRequestException, ConflictException, Injectable, NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { TenantContextService } from '@common/tenancy/tenant-context.service';
import { TenantRunner } from '@common/tenancy/tenant-runner.service';
import { rowsOf } from '@common/database/rows';
import { todayIn } from '../rates/rates.service';
import { ReservationsService } from '../reservations/reservations.service';
import { ACTIVE_STATUSES, makeReference } from '../reservations/reservation-status';
import {
  buildIcal, EventKind, EventState, EXPORT_CHANNELS, ExportChannel, exportFor, FeedSource, feedProblem, feedUrlProblem,
  importedGuestName, KnownEvent, maskUrl, ParsedEvent, parseIcal, planEvent, planMissing, RoomBooking, SOURCE_LABELS,
  sourceFromUrl,
} from './ical.rules';
import { IcalFetcher } from './ical.fetcher';
import { AddFeedDto, UpdateFeedDto } from './ical.dto';
import { publicApiUrl } from '@common/config/public-api';

const MANAGERS = ['vendor_owner', 'manager'];
const ACTIVE_SQL = `(${ACTIVE_STATUSES.map((s) => `'${s}'`).join(',')})`;

export interface SyncResult {
  ok: boolean;
  error: string | null;
  events: number;
  imported: number;
  moved: number;
  cancelled: number;
  conflicts: number;
  echoes: number;
  unchanged: number;
  skipped: number;
}

interface FeedRow {
  id: string; propertyId: string; roomId: string; roomName: string; roomTypeId: string; source: FeedSource;
  url: string; enabled: boolean; propertyName: string; timezone: string;
}

const FEED_COLS = `f.id, f.property_id AS "propertyId", f.room_id AS "roomId", rm.name AS "roomName",
  rm.room_type_id AS "roomTypeId", f.source, f.url, f.enabled, p.name AS "propertyName", p.timezone`;
const FEED_FROM = `ical_feeds f JOIN rooms rm ON rm.id = f.room_id JOIN properties p ON p.id = f.property_id`;

/**
 * Calendar sync. Export: a room's calendar for Airbnb, Booking.com or
 * anyone, found by its secret token with no session. Import: each feed is
 * fetched (outside any transaction when the worker does it), parsed, and
 * every event planned by the pure ical.rules: imported as a confirmed
 * booking, moved, cancelled when the channel drops it, recognised as an echo
 * of Suave's own export, or recorded as a conflict with the booking in the
 * way. The reservation EXCLUDE constraint has the last word on every import:
 * a refusal becomes a conflict, never a double booking.
 */
@Injectable()
export class IcalService {
  constructor(
    private readonly tenant: TenantContextService,
    private readonly runner: TenantRunner,
    @InjectDataSource() private readonly ds: DataSource,
    private readonly reservations: ReservationsService,
    private readonly fetcher: IcalFetcher,
  ) {}

  private q<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.tenant.getManager().query(sql, params).then(rowsOf<T>);
  }

  private get host() {
    return (process.env.PLATFORM_DOMAIN ?? 'suave.test').trim().toLowerCase();
  }

  /** Where OTAs fetch a room's calendar: the API's public address. */
  exportUrl(token: string, channel: ExportChannel) {
    return publicApiUrl(`public/ical/${token}/${channel}.ics`);
  }

  // ---- export (public) ----

  async exportCalendar(token: string, file: string): Promise<string> {
    const channel = /^([a-z_]+)\.ics$/.exec(file)?.[1] as ExportChannel | undefined;
    if (!channel || !EXPORT_CHANNELS.includes(channel)) throw new NotFoundException('Calendar not found');
    if (!/^[0-9a-f]{32,128}$/.test(token)) throw new NotFoundException('Calendar not found');
    const [hit] = await this.ds.query(`SELECT * FROM ical_room_for_token($1)`, [token]);
    if (!hit) throw new NotFoundException('Calendar not found');
    return this.runner.runInVendorContext(hit.vendorId, async () => {
      const [room] = await this.q(
        `SELECT rm.name, p.name AS "propertyName", p.timezone, rm.hk_status AS "hkStatus",
                to_char(rm.out_of_order_until, 'YYYY-MM-DD') AS "outOfOrderUntil"
           FROM rooms rm JOIN properties p ON p.id = rm.property_id WHERE rm.id = $1`,
        [hit.roomId],
      );
      const today = todayIn(room.timezone);
      const stays = await this.q(
        `SELECT id, to_char(check_in, 'YYYY-MM-DD') AS "checkIn", to_char(check_out, 'YYYY-MM-DD') AS "checkOut", source, status
           FROM reservations WHERE room_id = $1 AND status IN ${ACTIVE_SQL} AND check_out >= $2::date - 30`,
        [hit.roomId, today],
      );
      const outOfOrder = room.hkStatus === 'out_of_order' ? { from: today, until: room.outOfOrderUntil } : null;
      const events = exportFor({ channel, stays, outOfOrder, today, host: this.host });
      return buildIcal({ name: `${room.propertyName} · ${room.name}`, events, now: new Date() });
    });
  }

  // ---- settings and the screen ----

  async overview(propertyId: string) {
    const [p] = await this.q(`SELECT id, name, timezone FROM properties WHERE id = $1 AND deleted_at IS NULL`, [propertyId]);
    if (!p) throw new NotFoundException('Property not found');
    const manager = this.isManager();
    const rooms = await this.q(
      `SELECT rm.id, rm.name, rm.active, rt.name AS "roomTypeName", rm.ical_token AS "token"
         FROM rooms rm JOIN room_types rt ON rt.id = rm.room_type_id
        WHERE rm.property_id = $1 AND rm.deleted_at IS NULL
        ORDER BY rt.sort_order, rm.sort_order, rm.name`,
      [propertyId],
    );
    const feeds = await this.q(
      `SELECT f.id, f.room_id AS "roomId", rm.name AS "roomName", f.source, f.name, f.url, f.enabled,
              f.last_attempt_at AS "lastAttemptAt", f.last_synced_at AS "lastSyncedAt", f.last_status AS "lastStatus",
              f.last_error AS "lastError", f.last_event_count AS "lastEventCount",
              (SELECT count(*)::int FROM ical_events e WHERE e.feed_id = f.id AND e.state = 'booked') AS "booked",
              (SELECT count(*)::int FROM ical_events e WHERE e.feed_id = f.id AND e.state = 'conflict') AS "conflicts",
              (SELECT count(*)::int FROM ical_events e WHERE e.feed_id = f.id AND e.state = 'echo') AS "echoes"
         FROM ical_feeds f JOIN rooms rm ON rm.id = f.room_id
        WHERE f.property_id = $1
        ORDER BY rm.sort_order, rm.name, f.created_at`,
      [propertyId],
    );
    const conflicts = await this.q(
      `SELECT e.id, e.feed_id AS "feedId", f.source, rm.id AS "roomId", rm.name AS "roomName",
              to_char(e.check_in, 'YYYY-MM-DD') AS "checkIn", to_char(e.check_out, 'YYYY-MM-DD') AS "checkOut",
              e.summary, e.kind, e.note, e.first_seen_at AS "firstSeenAt",
              c.id AS "withId", c.reference AS "withReference", c.guest_name AS "withGuestName",
              to_char(c.check_in, 'YYYY-MM-DD') AS "withCheckIn", to_char(c.check_out, 'YYYY-MM-DD') AS "withCheckOut",
              c.source AS "withSource", e.reservation_id AS "reservationId"
         FROM ical_events e JOIN ical_feeds f ON f.id = e.feed_id JOIN rooms rm ON rm.id = f.room_id
         LEFT JOIN reservations c ON c.id = e.conflict_reservation_id
        WHERE f.property_id = $1 AND e.state = 'conflict' AND e.check_out > (now() AT TIME ZONE $2)::date
        ORDER BY e.check_in`,
      [propertyId, p.timezone],
    );
    return {
      property: { id: p.id, name: p.name },
      canManage: manager,
      rooms: rooms.map((r) => ({
        id: r.id, name: r.name, active: r.active, roomTypeName: r.roomTypeName,
        // The export address is the calendar's only key: owners and managers set up channels, so only they see it.
        exports: manager ? Object.fromEntries(EXPORT_CHANNELS.map((c) => [c, this.exportUrl(r.token, c)])) : null,
      })),
      feeds: feeds.map((f) => ({ ...f, url: maskUrl(f.url), sourceLabel: SOURCE_LABELS[f.source as FeedSource] })),
      conflicts: conflicts.map((c) => ({ ...c, sourceLabel: SOURCE_LABELS[c.source as FeedSource] })),
    };
  }

  async addFeed(dto: AddFeedDto) {
    const vendorId = this.vendor();
    const url = dto.url.trim();
    const problem = feedUrlProblem(url, { allowHttp: this.allowHttp() });
    if (problem) throw new BadRequestException(problem);
    const [room] = await this.q(`SELECT id, property_id AS "propertyId" FROM rooms WHERE id = $1 AND deleted_at IS NULL`, [dto.roomId]);
    if (!room) throw new NotFoundException('Room not found');
    let id: string;
    try {
      [{ id }] = await this.saved(() => this.q(
        `INSERT INTO ical_feeds (vendor_id, property_id, room_id, source, name, url, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [vendorId, room.propertyId, room.id, dto.source ?? sourceFromUrl(url), blankToNull(dto.name), url, this.userId()],
      ));
    } catch (e: any) {
      if (e?.code === '23505') throw new ConflictException('That calendar is already linked to this room.');
      throw e;
    }
    const sync = await this.syncNow(id);
    return { id, sync };
  }

  async updateFeed(id: string, dto: UpdateFeedDto) {
    const [cur] = await this.q(`SELECT id, url FROM ical_feeds WHERE id = $1`, [id]);
    if (!cur) throw new NotFoundException('Calendar not found');
    let url = cur.url;
    if (dto.url !== undefined) {
      url = dto.url.trim();
      const problem = feedUrlProblem(url, { allowHttp: this.allowHttp() });
      if (problem) throw new BadRequestException(problem);
    }
    try {
      await this.saved(() => this.q(
        `UPDATE ical_feeds SET url = $2, name = CASE WHEN $6::boolean THEN $3 ELSE name END, enabled = COALESCE($4, enabled),
                source = COALESCE($5, source), updated_at = now(),
                -- A new address is a new calendar: try it at the next pass.
                last_attempt_at = CASE WHEN url <> $2 THEN NULL ELSE last_attempt_at END
          WHERE id = $1`,
        [id, url, blankToNull(dto.name), dto.enabled ?? null, dto.source ?? null, dto.name !== undefined],
      ));
    } catch (e: any) {
      if (e?.code === '23505') throw new ConflictException('That calendar is already linked to this room.');
      throw e;
    }
    return { id };
  }

  /** "Sync now": fetch and apply inside the request, so the person sees the answer. */
  async syncNow(feedId: string): Promise<SyncResult> {
    const [f] = await this.q(`SELECT id, url, enabled FROM ical_feeds WHERE id = $1`, [feedId]);
    if (!f) throw new NotFoundException('Calendar not found');
    await this.q(`UPDATE ical_feeds SET last_attempt_at = now() WHERE id = $1`, [feedId]);
    const outcome = await this.fetch(f.url);
    return this.apply(feedId, outcome);
  }

  async rotateToken(roomId: string) {
    const [row] = await this.q(
      `UPDATE rooms SET ical_token = encode(gen_random_bytes(24), 'hex'), updated_at = now()
        WHERE id = $1 AND deleted_at IS NULL RETURNING ical_token AS "token"`,
      [roomId],
    );
    if (!row) throw new NotFoundException('Room not found');
    return { exports: Object.fromEntries(EXPORT_CHANNELS.map((c) => [c, this.exportUrl(row.token, c)])) };
  }

  /** A person has dealt with it (or decided not to): stays dismissed until the channel changes its dates. */
  async dismiss(eventId: string) {
    const [row] = await this.q(
      `UPDATE ical_events SET state = 'dismissed', resolved_at = now(), resolved_by = $2, updated_at = now()
        WHERE id = $1 AND state = 'conflict' AND reservation_id IS NULL RETURNING id`,
      [eventId, this.userId()],
    );
    if (!row) {
      const [e] = await this.q(`SELECT state, reservation_id AS "reservationId" FROM ical_events WHERE id = $1`, [eventId]);
      if (!e) throw new NotFoundException('Calendar event not found');
      if (e.reservationId) throw new BadRequestException('This stay was already imported; its booking keeps the old dates until the clash is cleared. Move the other booking, then sync again.');
      throw new BadRequestException('Only an open conflict can be dismissed.');
    }
    return { id: row.id, state: 'dismissed' };
  }

  // ---- the worker ----

  /** Ids of feeds due; the worker fetches each outside any transaction. */
  async due(everyMinutes: number, limit: number): Promise<Array<{ vendorId: string; feedId: string }>> {
    return this.ds.query(`SELECT * FROM ical_feeds_due($1, $2)`, [everyMinutes, limit]);
  }

  /**
   * One feed, as the worker runs it: claim it and read its address in one
   * short transaction, fetch with no transaction open (an OTA can take
   * seconds), then apply in another.
   */
  async syncFromWorker(vendorId: string, feedId: string): Promise<SyncResult | null> {
    const url = await this.runner.runInVendorContext(vendorId, async () => {
      const [f] = await this.q(
        `UPDATE ical_feeds SET last_attempt_at = now() WHERE id = $1 AND enabled RETURNING url`, [feedId],
      );
      return f?.url as string | undefined;
    });
    if (!url) return null;
    const outcome = await this.fetch(url);
    return this.runner.runInVendorContext(vendorId, () => this.apply(feedId, outcome));
  }

  private async fetch(url: string): Promise<{ body: string } | { error: string }> {
    try {
      return { body: await this.fetcher.fetch(url) };
    } catch (e: any) {
      const msg = e?.name === 'TimeoutError' ? 'The channel took too long to answer.' : String(e?.message ?? e).slice(0, 300);
      return { error: msg };
    }
  }

  // ---- applying a feed ----

  /**
   * Under the feed's row lock, so "Sync now" and the worker cannot import
   * the same event twice (the second would meet the first as a conflict).
   */
  async apply(feedId: string, outcome: { body: string } | { error: string }): Promise<SyncResult> {
    const [feed] = await this.q<FeedRow>(`SELECT ${FEED_COLS} FROM ${FEED_FROM} WHERE f.id = $1 FOR UPDATE OF f`, [feedId]);
    if (!feed) throw new NotFoundException('Calendar not found');
    const result: SyncResult = { ok: false, error: null, events: 0, imported: 0, moved: 0, cancelled: 0, conflicts: 0, echoes: 0, unchanged: 0, skipped: 0 };

    const parsed = 'body' in outcome ? parseIcal(outcome.body) : null;
    const problem = 'error' in outcome ? outcome.error : feedProblem(parsed!);
    if (problem) {
      await this.q(
        `UPDATE ical_feeds SET last_status = 'error', last_error = $2, updated_at = now() WHERE id = $1`, [feedId, problem],
      );
      return { ...result, error: problem };
    }

    const today = todayIn(feed.timezone);
    const known = await this.known(feedId);
    const byUid = new Map(known.map((k) => [k.uid, k]));
    const seen = new Set<string>();
    const incoming: ParsedEvent[] = [];
    for (const e of parsed!.events) {
      if (e.cancelled || seen.has(e.uid)) continue;
      seen.add(e.uid);
      incoming.push(e);
    }
    incoming.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
    result.events = incoming.length;
    result.skipped = parsed!.skipped;

    for (const event of incoming) {
      const k = byUid.get(event.uid) ?? null;
      const others = await this.roomBookings(feed.roomId, k?.reservationId ?? null);
      const plan = planEvent({ event, source: feed.source, known: k, others, today });
      switch (plan.action) {
        case 'skip':
          result.skipped++;
          break;
        case 'keep':
          // Only what the feed says and when it said it: a kept conflict or
          // dismissal keeps its note and the booking it named.
          await this.q(
            `UPDATE ical_events SET summary = $2, state = $3, last_seen_at = now(), updated_at = now(),
                    note = CASE WHEN $3 = 'booked' AND state = 'conflict' THEN NULL ELSE note END,
                    conflict_reservation_id = CASE WHEN $3 = 'booked' THEN NULL ELSE conflict_reservation_id END
              WHERE id = $1`,
            [k!.id, blankToNull(event.summary), plan.state],
          );
          result.unchanged++;
          break;
        case 'echo':
          await this.saveEvent(feed, event, k, { state: 'echo', kind: plan.kind, reservationId: null });
          result.echoes++;
          break;
        case 'conflict':
          await this.saveEvent(feed, event, k, { state: 'conflict', kind: plan.kind, reservationId: k?.reservationId ?? null, conflictWith: plan.with.id, note: plan.note });
          result.conflicts++;
          break;
        case 'import': {
          const made = await this.importStay(feed, event, plan.kind);
          if ('reservationId' in made) {
            await this.saveEvent(feed, event, k, { state: 'booked', kind: plan.kind, reservationId: made.reservationId });
            result.imported++;
          } else {
            await this.saveEvent(feed, event, k, { state: 'conflict', kind: plan.kind, reservationId: null, conflictWith: made.with?.id ?? null, note: made.note });
            result.conflicts++;
          }
          break;
        }
        case 'move': {
          const moved = await this.moveStay(feed, k!.reservationId!, event);
          if (moved === true) {
            await this.saveEvent(feed, event, k, { state: 'booked', kind: plan.kind, reservationId: k!.reservationId });
            result.moved++;
          } else {
            await this.saveEvent(feed, event, k, { state: 'conflict', kind: plan.kind, reservationId: k!.reservationId, conflictWith: moved.with?.id ?? null, note: moved.note });
            result.conflicts++;
          }
          break;
        }
      }
    }

    for (const k of known) {
      if (seen.has(k.uid)) continue;
      const what = planMissing(k, today);
      if (what === 'keep') continue;
      if (what === 'cancel') {
        await this.reservations.setStatus(k.reservationId!, {
          to: 'cancelled', reason: `Cancelled on ${SOURCE_LABELS[feed.source]}: no longer in its calendar`,
        });
        result.cancelled++;
      }
      await this.q(
        `UPDATE ical_events SET state = 'removed', updated_at = now(), note = $2 WHERE id = $1`,
        [k.id, what === 'cancel' ? 'No longer in the channel\'s calendar; the booking was cancelled.' : 'No longer in the channel\'s calendar.'],
      );
    }

    await this.q(
      `UPDATE ical_feeds SET last_status = 'ok', last_error = NULL, last_synced_at = now(), last_event_count = $2, updated_at = now()
        WHERE id = $1`,
      [feedId, incoming.length],
    );
    result.ok = true;
    return result;
  }

  private async known(feedId: string): Promise<KnownEvent[]> {
    return this.q<KnownEvent>(
      `SELECT e.id, e.uid, to_char(e.check_in, 'YYYY-MM-DD') AS "checkIn", to_char(e.check_out, 'YYYY-MM-DD') AS "checkOut",
              e.state, e.reservation_id AS "reservationId", r.status AS "reservationStatus",
              to_char(r.check_in, 'YYYY-MM-DD') AS "reservationCheckIn", to_char(r.check_out, 'YYYY-MM-DD') AS "reservationCheckOut"
         FROM ical_events e LEFT JOIN reservations r ON r.id = e.reservation_id
        WHERE e.feed_id = $1`,
      [feedId],
    );
  }

  /** The room's active bookings, but not the one this event made. */
  private roomBookings(roomId: string, exceptId: string | null): Promise<RoomBooking[]> {
    return this.q<RoomBooking>(
      `SELECT id, reference, to_char(check_in, 'YYYY-MM-DD') AS "checkIn", to_char(check_out, 'YYYY-MM-DD') AS "checkOut"
         FROM reservations
        WHERE room_id = $1 AND status IN ${ACTIVE_SQL} AND ($2::uuid IS NULL OR id <> $2::uuid)
        ORDER BY check_in`,
      [roomId, exceptId],
    );
  }

  private async saveEvent(
    feed: FeedRow, event: ParsedEvent, k: KnownEvent | null,
    s: { state: EventState; kind?: EventKind; reservationId: string | null; conflictWith?: string | null; note?: string | null },
  ) {
    const resolved = s.state === 'dismissed';
    if (k) {
      await this.q(
        `UPDATE ical_events SET check_in = $2::date, check_out = $3::date, summary = $4, kind = COALESCE($5, kind), state = $6,
                reservation_id = $7, conflict_reservation_id = $8, note = $9, last_seen_at = now(), updated_at = now(),
                resolved_at = CASE WHEN $10::boolean THEN resolved_at END,
                resolved_by = CASE WHEN $10::boolean THEN resolved_by END
          WHERE id = $1`,
        [k.id, event.start, event.end, blankToNull(event.summary), s.kind ?? null, s.state, s.reservationId,
          s.conflictWith ?? null, s.note ?? null, resolved],
      );
      return;
    }
    await this.q(
      `INSERT INTO ical_events (vendor_id, feed_id, uid, check_in, check_out, summary, kind, state, reservation_id,
                                conflict_reservation_id, note)
       VALUES ($1, $2, $3, $4::date, $5::date, $6, $7, $8, $9, $10, $11)`,
      [this.vendor(), feed.id, event.uid, event.start, event.end, blankToNull(event.summary), s.kind ?? 'reservation', s.state,
        s.reservationId, s.conflictWith ?? null, s.note ?? null],
    );
  }

  /**
   * An OTA booking is a fact, not a sale: no quote, no price, no rate rules
   * and no out-of-order refusal (the guest has booked; the desk must know).
   * Only the exclusion constraint can say no, and then it is a conflict.
   */
  private async importStay(feed: FeedRow, event: ParsedEvent, kind: EventKind): Promise<{ reservationId: string } | { with: RoomBooking | null; note: string }> {
    const reference = await this.newReference(feed.propertyName);
    const label = SOURCE_LABELS[feed.source];
    const notes = `Imported from the ${label} calendar${event.summary ? ` (“${event.summary}”)` : ''}. Party, contact details and price are not in the calendar: add them from ${label}.`;
    try {
      const [row] = await this.saved(() => this.q(
        `INSERT INTO reservations (vendor_id, property_id, room_id, room_type_id, reference, status, check_in, check_out,
                                   adults, children, guest_name, notes, source, total_cents, confirmed_at)
         VALUES ($1, $2, $3, $4, $5, 'confirmed', $6::date, $7::date, 1, 0, $8, $9, $10, 0, now())
         RETURNING id`,
        [this.vendor(), feed.propertyId, feed.roomId, feed.roomTypeId, reference, event.start, event.end,
          importedGuestName(feed.source, kind), notes, feed.source],
      ));
      await this.q(
        `INSERT INTO reservation_events (vendor_id, reservation_id, kind, from_status, to_status, actor_user_id, note)
         VALUES ($1, $2, 'status', NULL, 'confirmed', $3, $4)`,
        [this.vendor(), row.id, this.userId(), `Imported from the ${label} calendar`],
      );
      return { reservationId: row.id };
    } catch (e: any) {
      if (e?.code !== '23P01') throw e;
      const [hit] = await this.roomBookings(feed.roomId, null).then((b) => b.filter((x) => x.checkIn < event.end && event.start < x.checkOut));
      return { with: hit ?? null, note: `${label} has a stay on nights ${hit?.reference ?? 'another booking'} already holds. Move one of them, then sync again.` };
    }
  }

  private async moveStay(feed: FeedRow, reservationId: string, event: ParsedEvent): Promise<true | { with: RoomBooking | null; note: string }> {
    const label = SOURCE_LABELS[feed.source];
    try {
      await this.saved(() => this.q(
        `UPDATE reservations SET check_in = $2::date, check_out = $3::date, updated_at = now() WHERE id = $1`,
        [reservationId, event.start, event.end],
      ));
      await this.q(
        `INSERT INTO reservation_events (vendor_id, reservation_id, kind, from_status, to_status, actor_user_id, note)
         SELECT $1, id, 'change', status, status, $3, $4 FROM reservations WHERE id = $2`,
        [this.vendor(), reservationId, this.userId(), `Dates changed on ${label}: now ${event.start} to ${event.end}`],
      );
      return true;
    } catch (e: any) {
      if (e?.code !== '23P01') throw e;
      const [hit] = await this.roomBookings(feed.roomId, reservationId).then((b) => b.filter((x) => x.checkIn < event.end && event.start < x.checkOut));
      return { with: hit ?? null, note: `${label} moved this stay onto nights ${hit?.reference ?? 'another booking'} already holds. The booking keeps its old dates until that is cleared.` };
    }
  }

  /** A savepoint, so a refused write leaves the surrounding transaction usable. */
  private async saved<T>(write: () => Promise<T>): Promise<T> {
    await this.q('SAVEPOINT ical_write');
    try {
      const out = await write();
      await this.q('RELEASE SAVEPOINT ical_write');
      return out;
    } catch (e) {
      await this.q('ROLLBACK TO SAVEPOINT ical_write');
      throw e;
    }
  }

  private async newReference(propertyName: string): Promise<string> {
    for (let i = 0; i < 8; i++) {
      const ref = makeReference(propertyName);
      const [hit] = await this.q(`SELECT 1 FROM reservations WHERE reference = $1`, [ref]);
      if (!hit) return ref;
    }
    throw new ConflictException('Could not allocate a booking reference.');
  }

  private allowHttp() {
    return process.env.ICAL_ALLOW_PRIVATE_HOSTS === 'true' && process.env.NODE_ENV !== 'production';
  }

  private isManager() {
    const roles = this.tenant.get()?.roles ?? [];
    return roles.some((r) => MANAGERS.includes(r));
  }

  private vendor(): string {
    const v = this.tenant.vendorId;
    if (!v) throw new BadRequestException('Sign in to a property to manage its calendars.');
    return v;
  }

  private userId(): string | null {
    return this.tenant.get()?.userId ?? null;
  }
}

function blankToNull(s: string | null | undefined): string | null {
  const t = (s ?? '').trim();
  return t ? t : null;
}
