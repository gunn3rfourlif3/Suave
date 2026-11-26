import {
  BadRequestException, ConflictException, Injectable, Logger, NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { TenantContextService } from '@common/tenancy/tenant-context.service';
import { TenantRunner } from '@common/tenancy/tenant-runner.service';
import { rowsOf } from '@common/database/rows';
import { RatesService, todayIn } from '../rates/rates.service';
import { ReservationsService } from '../reservations/reservations.service';
import { PaymentsService } from '../payments/payments.service';
import { GuestsService } from '../guests/guests.service';
import { HostsService } from '../hosts/hosts.service';
import { normaliseCustomDomain } from '../hosts/custom-domain';
import { nightsBetween } from '../rates/quote.engine';
import { isOpen } from '../payments/payment.rules';
import {
  normaliseColour, Offer, offerFor, paymentAsk, pickSite, PublicRoomType, settingsWarnings, SiteRow, SitePayment,
  searchProblems, slugFrom, slugProblem, sortOffers,
} from './booking.rules';
import { BookDto, SearchDto, SiteQueryDto, SiteSettingsDto } from './booking.dto';

interface SiteSettings {
  id: string | null; propertyId: string; enabled: boolean; slug: string; domain: string | null; headline: string | null;
  intro: string | null; brandColor: string | null; terms: string | null; payment: SitePayment; holdMinutes: number;
  minLeadDays: number; maxAdvanceDays: number;
}

const SITE_COLS = `s.id, s.property_id AS "propertyId", s.enabled, s.slug, s.domain, s.headline, s.intro,
  s.brand_color AS "brandColor", s.terms, s.payment, s.hold_minutes AS "holdMinutes", s.min_lead_days AS "minLeadDays",
  s.max_advance_days AS "maxAdvanceDays"`;

/** Marketing wording the guest ticks on the site, stored with their consent as evidence. */
const MARKETING_WORDING = 'Send me news and offers from the property by email. I can unsubscribe at any time.';

/**
 * The direct booking site. Public reads and the booking itself have no
 * session: the host (as the web app's brand key) finds the site through
 * SECURITY DEFINER booking_sites_for_key, and everything after runs inside
 * that vendor's RLS through TenantRunner, so a guest can only ever touch the
 * property whose site they are on.
 *
 * A booking is a hold for the site's minutes with a card payment asked for
 * at once; the payment succeeding confirms it (PaymentsService), and a guest
 * who walks away leaves a hold that lapses on its own (expire_holds).
 */
@Injectable()
export class BookingService {
  private readonly log = new Logger('Booking');

  constructor(
    private readonly tenant: TenantContextService,
    private readonly runner: TenantRunner,
    @InjectDataSource() private readonly ds: DataSource,
    private readonly rates: RatesService,
    private readonly reservations: ReservationsService,
    private readonly payments: PaymentsService,
    private readonly guests: GuestsService,
    private readonly hosts: HostsService,
  ) {}

  private q<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.tenant.getManager().query(sql, params).then(rowsOf<T>);
  }

  private get platformDomain() {
    return (process.env.PLATFORM_DOMAIN ?? 'suave.test').trim().toLowerCase();
  }

  // ---- public ----

  async site(dto: SiteQueryDto) {
    const pick = await this.find(dto);
    if (pick.kind === 'choose') return { choose: pick.choices };
    const site = pick.site;
    return this.runner.runInVendorContext(site.vendorId, async () => {
      const s = await this.settingsOf(site.propertyId);
      const [p] = await this.q(
        `SELECT name, type, description, address, email, phone, timezone, deposit_bps AS "depositBps",
                tourism_levy_bps AS "tourismLevyBps",
                to_char(check_in_time, 'HH24:MI') AS "checkInTime", to_char(check_out_time, 'HH24:MI') AS "checkOutTime"
           FROM properties WHERE id = $1`,
        [site.propertyId],
      );
      const roomTypes = await this.roomTypes(site.propertyId);
      const plans = await this.plans(site.propertyId);
      const address = p.address ?? {};
      return {
        matchedBy: site.matchedBy,
        slug: s.slug,
        property: {
          name: p.name, type: p.type, description: p.description,
          // The town, not the street: the street is for the confirmation.
          place: [address.suburb, address.city, address.province].filter(Boolean).join(', ') || null,
          email: p.email, phone: p.phone, checkInTime: p.checkInTime, checkOutTime: p.checkOutTime,
          today: todayIn(p.timezone), tourismLevy: Number(p.tourismLevyBps) > 0,
        },
        headline: s.headline, intro: s.intro, brandColor: s.brandColor, terms: s.terms,
        payment: paymentAsk(s.payment, Number(p.depositBps), 10_000).purpose === 'guarantee' ? 'guarantee' : s.payment,
        depositPercent: s.payment === 'deposit' ? Number(p.depositBps) / 100 : null,
        holdMinutes: s.holdMinutes, minLeadDays: s.minLeadDays, maxAdvanceDays: s.maxAdvanceDays,
        roomTypes,
        plans: plans.map((x) => ({ id: x.id, name: x.name, description: x.description, mealPlan: x.mealPlan, policy: x.policy, policyDescription: x.policyDescription })),
      };
    });
  }

  async availability(dto: SearchDto) {
    const site = await this.one(dto);
    return this.runner.runInVendorContext(site.vendorId, () => this.search(site.propertyId, dto));
  }

  async book(dto: BookDto) {
    const site = await this.one(dto);
    return this.runner.runInVendorContext(site.vendorId, async () => {
      const again = await this.byRequestKey(dto.requestKey);
      if (again) return again;

      const s = await this.settingsOf(site.propertyId);
      const [p] = await this.q(`SELECT timezone, deposit_bps AS "depositBps" FROM properties WHERE id = $1`, [site.propertyId]);
      const children = dto.children ?? 0;
      const problems = searchProblems({
        checkIn: dto.checkIn, checkOut: dto.checkOut, adults: dto.adults, children, today: todayIn(p.timezone),
        minLeadDays: s.minLeadDays, maxAdvanceDays: s.maxAdvanceDays,
      });
      if (problems.length) throw new BadRequestException(problems);

      const [type] = await this.q(`SELECT id FROM room_types WHERE id = $1 AND property_id = $2 AND deleted_at IS NULL`, [dto.roomTypeId, site.propertyId]);
      if (!type) throw new NotFoundException('That room is not offered here.');
      const [plan] = await this.q(`SELECT id FROM rate_plans WHERE id = $1 AND property_id = $2 AND active AND deleted_at IS NULL`, [dto.ratePlanId, site.propertyId]);
      if (!plan) throw new NotFoundException('That rate is no longer offered. Please search again.');

      const { quotes } = await this.rates.quote({
        roomTypeId: dto.roomTypeId, ratePlanId: dto.ratePlanId, checkIn: dto.checkIn, checkOut: dto.checkOut, adults: dto.adults, children,
      });
      const quote = quotes[0];
      if (!quote?.available || !quote.nights.length) throw new BadRequestException(quote?.problems?.length ? quote.problems : ['Those nights cannot be booked online.']);
      if (quote.totalCents !== dto.expectedTotalCents) {
        throw new ConflictException({
          message: 'The price for these nights has changed since you searched. Please check the new price and book again.',
          code: 'price_changed',
          totalCents: quote.totalCents,
        });
      }

      const rooms = (await this.reservations.availability({ propertyId: site.propertyId, checkIn: dto.checkIn, checkOut: dto.checkOut }))
        .filter((r: any) => r.roomTypeId === dto.roomTypeId && r.active && r.free);
      if (!rooms.length) throw new ConflictException('That room has just been booked for some of those nights. Please search again.');

      let created: any = null;
      for (const room of rooms) {
        try {
          created = await this.reservations.create({
            roomId: room.id, ratePlanId: dto.ratePlanId, checkIn: dto.checkIn, checkOut: dto.checkOut, adults: dto.adults, children,
            guestName: dto.guestName, guestEmail: dto.guestEmail, guestPhone: dto.guestPhone, notes: dto.notes,
            source: 'website', status: 'hold',
          }, { holdMinutes: s.holdMinutes, requestKey: dto.requestKey, note: 'Booked on the booking site; held until the guest pays' });
          break;
        } catch (e: any) {
          // Another guest took this room between the list and the insert:
          // the constraint said so, the savepoint kept us going, try the next.
          if (e instanceof ConflictException) continue;
          if (e?.code === '23505' && String(e?.constraint ?? e?.message).includes('request_key')) {
            const same = await this.byRequestKey(dto.requestKey);
            if (same) return same;
          }
          throw e;
        }
      }
      if (!created) throw new ConflictException('That room has just been booked for some of those nights. Please search again.');
      if (created.totalCents !== dto.expectedTotalCents) {
        // The quote above and the booking's own quote ran in one transaction,
        // so this would mean the two pricing paths disagree. Refuse loudly.
        throw new ConflictException('The price could not be confirmed. Please search again.');
      }

      const ask = paymentAsk(s.payment, Number(p.depositBps), created.totalCents);
      await this.payments.request(created.id, { purpose: ask.purpose, amountCents: ask.amountCents, note: 'Asked for by the booking site' });

      if (dto.marketingConsent && created.guestId) {
        await this.guests.setMarketing(created.guestId, { consent: true, method: 'online', wording: MARKETING_WORDING });
      }
      return this.byRequestKey(dto.requestKey);
    });
  }

  // ---- back office ----

  async settings(propertyId: string) {
    await this.propertyOf(propertyId);
    return this.present(await this.settingsOf(propertyId));
  }

  async saveSettings(propertyId: string, dto: SiteSettingsDto) {
    const prop = await this.propertyOf(propertyId);
    const cur = await this.settingsOf(propertyId);
    const next: SiteSettings = { ...cur };
    if (dto.enabled !== undefined) next.enabled = dto.enabled;
    if (dto.slug !== undefined) {
      const slug = slugFrom(dto.slug);
      const problem = slugProblem(slug);
      if (problem) throw new BadRequestException(problem);
      next.slug = slug;
    }
    if (dto.domain !== undefined) {
      if (!dto.domain || !dto.domain.trim()) next.domain = null;
      else {
        const d = normaliseCustomDomain(dto.domain, this.platformDomain);
        if (!d.ok) throw new BadRequestException(d.error);
        next.domain = d.domain;
      }
    }
    if (dto.headline !== undefined) next.headline = blank(dto.headline);
    if (dto.intro !== undefined) next.intro = blank(dto.intro);
    if (dto.terms !== undefined) next.terms = blank(dto.terms);
    if (dto.brandColor !== undefined) {
      const c = normaliseColour(dto.brandColor);
      if (!c.ok) throw new BadRequestException(c.error);
      next.brandColor = c.colour;
    }
    if (dto.payment !== undefined) next.payment = dto.payment;
    if (dto.holdMinutes !== undefined) next.holdMinutes = dto.holdMinutes;
    if (dto.minLeadDays !== undefined) next.minLeadDays = dto.minLeadDays;
    if (dto.maxAdvanceDays !== undefined) next.maxAdvanceDays = dto.maxAdvanceDays;
    if (next.enabled && prop.status !== 'active') throw new BadRequestException('An archived property cannot take bookings online.');

    if (next.domain && next.domain !== cur.domain) {
      const [{ taken }] = await this.q(`SELECT booking_domain_taken($1, $2) AS taken`, [next.domain, propertyId]);
      if (taken) throw new ConflictException(`${next.domain} is already in use on Suave. If it is yours, ask Suave support to move it.`);
    }
    const [slugHit] = await this.q(`SELECT 1 FROM booking_sites WHERE slug = $1 AND property_id <> $2`, [next.slug, propertyId]);
    if (slugHit) throw new ConflictException(`Another of your properties already uses the web address name “${next.slug}”.`);

    await this.q('SAVEPOINT booking_site_write');
    try {
      await this.q(
        `INSERT INTO booking_sites (vendor_id, property_id, enabled, slug, domain, headline, intro, brand_color, terms, payment,
                                    hold_minutes, min_lead_days, max_advance_days)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         ON CONFLICT (property_id) DO UPDATE SET enabled = EXCLUDED.enabled, slug = EXCLUDED.slug, domain = EXCLUDED.domain,
           headline = EXCLUDED.headline, intro = EXCLUDED.intro, brand_color = EXCLUDED.brand_color, terms = EXCLUDED.terms,
           payment = EXCLUDED.payment, hold_minutes = EXCLUDED.hold_minutes, min_lead_days = EXCLUDED.min_lead_days,
           max_advance_days = EXCLUDED.max_advance_days, updated_at = now()`,
        [this.vendor(), propertyId, next.enabled, next.slug, next.domain, next.headline, next.intro, next.brandColor, next.terms,
          next.payment, next.holdMinutes, next.minLeadDays, next.maxAdvanceDays],
      );
      await this.q('RELEASE SAVEPOINT booking_site_write');
    } catch (e: any) {
      await this.q('ROLLBACK TO SAVEPOINT booking_site_write');
      // The checks above name the clash; this is the race they cannot see.
      if (e?.code === '23505') throw new ConflictException('That web address or domain was just taken. Choose another.');
      throw e;
    }
    // A domain just set must get its certificate on the first visit, not after the deny cache runs out.
    if (next.domain !== cur.domain || next.enabled !== cur.enabled) this.hosts.forget();
    return this.present(await this.settingsOf(propertyId));
  }

  // ---- helpers ----

  private async find(dto: SiteQueryDto) {
    const rows = await this.ds.query(`SELECT * FROM booking_sites_for_key($1)`, [dto.site.trim().toLowerCase()]);
    const pick = pickSite(rows as SiteRow[], dto.property);
    if (pick.kind === 'none') throw new NotFoundException('There is no booking site here.');
    return pick;
  }

  private async one(dto: SiteQueryDto): Promise<SiteRow> {
    const pick = await this.find(dto);
    if (pick.kind !== 'site') throw new BadRequestException('Choose a property first.');
    return pick.site;
  }

  private async search(propertyId: string, dto: SearchDto) {
    const s = await this.settingsOf(propertyId);
    const [p] = await this.q(`SELECT timezone FROM properties WHERE id = $1`, [propertyId]);
    const children = dto.children ?? 0;
    const problems = searchProblems({
      checkIn: dto.checkIn, checkOut: dto.checkOut, adults: dto.adults, children, today: todayIn(p.timezone),
      minLeadDays: s.minLeadDays, maxAdvanceDays: s.maxAdvanceDays,
    });
    const base = { checkIn: dto.checkIn, checkOut: dto.checkOut, adults: dto.adults, children };
    if (problems.length) return { ...base, nights: 0, problems, offers: [] as Offer[] };

    const rooms = await this.reservations.availability({ propertyId, checkIn: dto.checkIn, checkOut: dto.checkOut });
    const free = new Map<string, number>();
    for (const r of rooms as any[]) if (r.active && r.free) free.set(r.roomTypeId, (free.get(r.roomTypeId) ?? 0) + 1);
    const plans = await this.plans(propertyId);
    const planInfo = new Map(plans.map((x) => [x.id, { mealPlan: x.mealPlan, policy: x.policy }]));
    const offers: Offer[] = [];
    // One quote after another: one request, one connection (CLAUDE.md).
    for (const t of await this.roomTypes(propertyId)) {
      const { quotes } = await this.rates.quote({ roomTypeId: t.id, checkIn: dto.checkIn, checkOut: dto.checkOut, adults: dto.adults, children });
      offers.push(offerFor(t, free.get(t.id) ?? 0, quotes, planInfo));
    }
    return { ...base, nights: nightsBetween(dto.checkIn, dto.checkOut), problems: [], offers: sortOffers(offers) };
  }

  /** Room types with at least one room on sale; the rest are not the guest's concern. */
  private async roomTypes(propertyId: string): Promise<PublicRoomType[]> {
    const rows = await this.q(
      `SELECT t.id, t.name, t.description, t.max_occupancy AS "maxOccupancy", t.bed_configuration AS beds,
              t.amenities, t.size_sqm AS "sizeSqm"
         FROM room_types t
        WHERE t.property_id = $1 AND t.deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM rooms r WHERE r.room_type_id = t.id AND r.active AND r.deleted_at IS NULL)
        ORDER BY t.sort_order, t.name`,
      [propertyId],
    );
    return rows.map((r: any) => ({ ...r, beds: Array.isArray(r.beds) ? r.beds : [], amenities: r.amenities ?? [] }));
  }

  private plans(propertyId: string) {
    return this.q<{ id: string; name: string; description: string | null; mealPlan: string | null; policy: string | null; policyDescription: string | null }>(
      `SELECT rp.id, rp.name, rp.description, rp.meal_plan AS "mealPlan", cp.name AS policy, cp.description AS "policyDescription"
         FROM rate_plans rp LEFT JOIN cancellation_policies cp ON cp.id = rp.cancellation_policy_id
        WHERE rp.property_id = $1 AND rp.active AND rp.deleted_at IS NULL
        ORDER BY rp.sort_order, rp.name`,
      [propertyId],
    );
  }

  /** The stored settings, or the defaults a site starts from (switched off). */
  private async settingsOf(propertyId: string): Promise<SiteSettings> {
    const [row] = await this.q<SiteSettings>(`SELECT ${SITE_COLS} FROM booking_sites s WHERE s.property_id = $1`, [propertyId]);
    if (row) return row;
    const [p] = await this.q(`SELECT name FROM properties WHERE id = $1`, [propertyId]);
    return {
      id: null, propertyId, enabled: false, slug: slugFrom(p?.name ?? '') || 'stay', domain: null, headline: null, intro: null,
      brandColor: null, terms: null, payment: 'deposit', holdMinutes: 30, minLeadDays: 0, maxAdvanceDays: 540,
    };
  }

  /** What a booking made with this key looks like to the guest who made it. */
  private async byRequestKey(key: string) {
    const [r] = await this.q(
      `SELECT r.id, r.reference, r.status, r.total_cents AS "totalCents", r.hold_expires_at AS "holdExpiresAt",
              to_char(r.check_in, 'YYYY-MM-DD') AS "checkIn", to_char(r.check_out, 'YYYY-MM-DD') AS "checkOut",
              rt.name AS "roomType", rp.name AS "ratePlan"
         FROM reservations r JOIN room_types rt ON rt.id = r.room_type_id LEFT JOIN rate_plans rp ON rp.id = r.rate_plan_id
        WHERE r.request_key = $1`,
      [key],
    );
    if (!r) return null;
    const [pay] = await this.q(
      `SELECT pay_token AS "payToken", purpose, amount_cents AS "amountCents", status FROM payments
        WHERE reservation_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [r.id],
    );
    const open = pay && isOpen(pay.status);
    return {
      reference: r.reference, status: r.status, totalCents: Number(r.totalCents), holdExpiresAt: r.holdExpiresAt,
      checkIn: r.checkIn, checkOut: r.checkOut, roomType: r.roomType, ratePlan: r.ratePlan,
      payment: pay ? { purpose: pay.purpose, amountCents: Number(pay.amountCents), status: pay.status, payToken: open ? pay.payToken : null } : null,
    };
  }

  private async propertyOf(id: string) {
    const [p] = await this.q(`SELECT id, status, deposit_bps AS "depositBps" FROM properties WHERE id = $1 AND deleted_at IS NULL`, [id]);
    if (!p) throw new NotFoundException('Property not found');
    return p;
  }

  private async present(s: SiteSettings) {
    const [v] = await this.q(`SELECT slug, custom_domain AS "customDomain" FROM vendors WHERE id = $1`, [this.vendor()]);
    const [p] = await this.q(`SELECT deposit_bps AS "depositBps" FROM properties WHERE id = $1`, [s.propertyId]);
    const [{ n: activePlans }] = await this.q(`SELECT count(*)::int AS n FROM rate_plans WHERE property_id = $1 AND active AND deleted_at IS NULL`, [s.propertyId]);
    const [{ n: pricedTypes }] = await this.q(
      `SELECT count(DISTINCT rp.room_type_id)::int AS n FROM rate_prices rp JOIN rate_plans pl ON pl.id = rp.rate_plan_id
        WHERE pl.property_id = $1 AND pl.active AND pl.deleted_at IS NULL AND rp.season_id IS NULL`,
      [s.propertyId],
    );
    const [{ n: sites }] = await this.q(`SELECT count(*)::int AS n FROM booking_sites WHERE enabled`);
    const pd = this.platformDomain;
    // With several properties online, a vendor address needs the property named.
    const path = sites > 1 || !s.enabled ? `/?property=${s.slug}` : '/';
    const addresses = [
      `https://book.${v.slug}.${pd}${path}`,
      v.customDomain ? `https://book.${v.customDomain}${path}` : null,
      s.domain ? `https://${s.domain}/` : null,
    ].filter(Boolean);
    const web = (process.env.WEB_BASE ?? 'http://localhost:3101').replace(/\/$/, '');
    return {
      ...s,
      addresses,
      preview: `${web}/book?site=${encodeURIComponent(v.slug)}&property=${encodeURIComponent(s.slug)}`,
      // What the owner's DNS needs for their own domain; Caddy then obtains the certificate on demand.
      dns: s.domain ? { host: s.domain, also: [`www.${s.domain}`], pointTo: process.env.PLATFORM_IP || `app.${pd}` } : null,
      warnings: settingsWarnings({ enabled: s.enabled, payment: s.payment, depositBps: Number(p?.depositBps ?? 0), activePlans, pricedTypes }),
    };
  }

  private vendor(): string {
    const v = this.tenant.vendorId;
    if (!v) throw new BadRequestException('Sign in to a property to manage its booking site.');
    return v;
  }
}

function blank(s: string | null | undefined): string | null {
  const t = (s ?? '').trim();
  return t ? t : null;
}
