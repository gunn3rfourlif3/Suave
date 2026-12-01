import 'reflect-metadata';
import dataSource from '../src/common/database/data-source';
import { rowsOf } from '../src/common/database/rows';
import { CHART } from '../src/modules/ledger/chart';
import { demoHistory } from './demo-history';
import { DEFAULT_TEMPLATES, preview, renderTemplate, stayVars } from '../src/modules/messaging/messaging.rules';

/**
 * Demo seed: one property, "Kloof House", its staff logins, rooms, rates and a
 * week of demo bookings.
 *
 * Runs as the database owner (DATABASE_URL), which bypasses RLS so it can write
 * across the vendor. Idempotent: natural-key guards and ON CONFLICT, so it is
 * safe to re-run after every migration.
 *
 * Logins (passwordless; with OTP_CHANNELS=console the code prints to the API
 * window):
 *   owner@demo.test       vendor_owner
 *   frontdesk@demo.test   front_desk
 *
 * Fictional people and a fictional business on reserved .test addresses, so
 * nothing here can ever email a real person.
 */
const KLOOF_HOUSE = {
  name: 'Kloof House',
  slug: 'kloof-house',
  type: 'boutique_hotel',
  branding: {
    tagline: 'A quiet house above the city.',
    logo: { text: 'KLOOF HOUSE' },
    contact: {
      email: 'stay@kloofhouse.test',
      phone: '+27215550100',
      address: 'Kloof Nek Road, Tamboerskloof, Cape Town',
    },
  },
};

const STAFF: Array<{ name: string; email: string; phone: string; role: string }> = [
  { name: 'Thandi Mokoena', email: 'owner@demo.test', phone: '+27825550101', role: 'vendor_owner' },
  { name: 'Pieter van Wyk', email: 'frontdesk@demo.test', phone: '+27825550102', role: 'front_desk' },
  { name: 'Nomsa Khumalo', email: 'housekeeping@demo.test', phone: '+27825550103', role: 'housekeeping' },
  { name: 'Johan Pretorius', email: 'maintenance@demo.test', phone: '+27825550104', role: 'maintenance' },
];

/**
 * Kloof House's inventory: seven rooms in three types. Room names follow Cape
 * flora and mountains so the week grid reads like a real house, not "Room 1".
 */
const PROPERTY = {
  name: 'Kloof House',
  type: 'boutique_hotel',
  description: 'A restored 1920s house on the slopes of Table Mountain, with seven rooms around a walled garden.',
  address: { line1: 'Kloof Nek Road', suburb: 'Tamboerskloof', city: 'Cape Town', province: 'Western Cape', postalCode: '8001', country: 'South Africa' },
  email: 'stay@kloofhouse.test',
  phone: '+27215550100',
};

const ROOM_TYPES: Array<{
  name: string; code: string; description: string; maxOccupancy: number; maxAdults: number | null;
  maxChildren: number | null; beds: Array<{ type: string; count: number }>; amenities: string[]; sizeSqm: number;
  rooms: string[];
}> = [
  {
    name: 'Garden Room', code: 'GR', sizeSqm: 24, maxOccupancy: 2, maxAdults: 2, maxChildren: 0,
    description: 'Opens onto the walled garden. Linen, oak floors and morning light.',
    beds: [{ type: 'queen', count: 1 }],
    amenities: ['Garden view', 'Rain shower', 'Wi-Fi', 'Nespresso machine', 'Air conditioning'],
    rooms: ['Protea', 'Fynbos', 'Buchu', 'Erica'],
  },
  {
    name: 'Mountain Suite', code: 'MS', sizeSqm: 42, maxOccupancy: 3, maxAdults: 2, maxChildren: 1,
    description: 'Upstairs, with a private balcony facing the mountain and a freestanding bath.',
    beds: [{ type: 'king', count: 1 }, { type: 'sofa_bed', count: 1 }],
    amenities: ['Mountain view', 'Private balcony', 'Freestanding bath', 'Wi-Fi', 'Fireplace', 'Air conditioning'],
    rooms: ["Lion's Head", 'Signal Hill'],
  },
  {
    name: 'The Loft', code: 'LF', sizeSqm: 60, maxOccupancy: 4, maxAdults: 4, maxChildren: 2,
    description: 'The top of the house: two bedrooms under the eaves and a reading room. Suits a family.',
    beds: [{ type: 'king', count: 1 }, { type: 'twin', count: 2 }],
    amenities: ['City view', 'Two bedrooms', 'Kitchenette', 'Wi-Fi', 'Air conditioning'],
    rooms: ['The Loft'],
  },
];

/**
 * Kloof House's rates, in rand incl. VAT. Base prices are the winter rack
 * rate; seasons lift them. Non-refundable is the flexible rate less 10%.
 */
const RATES = {
  levyBps: 100, // TOMSA 1%
  base: { GR: 3200, MS: 4800, LF: 6500 } as Record<string, number>,
  baseOccupancy: { GR: 2, MS: 2, LF: 4 } as Record<string, number>,
  extraAdult: 900,
  extraChild: 450,
  seasons: [
    { name: 'Summer', start: '2026-11-01', end: '2027-03-31', priority: 1, uplift: 1.25, minStay: null, cta: false },
    { name: 'Festive', start: '2026-12-15', end: '2027-01-05', priority: 10, uplift: 1.6, minStay: 3, cta: false },
    { name: "New Year's Eve", start: '2026-12-31', end: '2026-12-31', priority: 20, uplift: null, minStay: null, cta: true },
  ],
  policies: [
    { name: 'Flexible', tiers: [{ daysBefore: 14, chargePercent: 50 }, { daysBefore: 2, chargePercent: 100 }], nonRefundable: false,
      description: 'Free cancellation until 14 days before arrival; half the stay after that, the full stay within 48 hours.' },
    { name: 'Non-refundable', tiers: [], nonRefundable: true, description: 'Paid in full at booking and not refunded.' },
  ],
  plans: [
    { name: 'Bed and breakfast', code: 'BB', policy: 'Flexible', factor: 1, sort: 0 },
    { name: 'Non-refundable B&B', code: 'NRBB', policy: 'Non-refundable', factor: 0.9, sort: 1 },
  ],
};

/**
 * A week of demo bookings around the day the seed runs, so the calendar opens
 * on something real: a guest in house, arrivals today, a provisional hold, an
 * enquiry and one departed. Offsets are nights from today in Johannesburg.
 * Fixed references make them idempotent; one that would overlap a real
 * booking is skipped, never forced.
 */
const DEMO_STAYS: Array<{ ref: string; room: string; from: number; nights: number; status: string; guest: string; adults: number; children: number; source: string }> = [
  { ref: 'KH-DMA', room: 'Protea', from: -1, nights: 3, status: 'checked_in', guest: 'Thandi Mokoena', adults: 2, children: 0, source: 'direct' },
  { ref: 'KH-DMC', room: 'Fynbos', from: 0, nights: 3, status: 'confirmed', guest: 'James and Ana Whitfield', adults: 2, children: 0, source: 'email' },
  { ref: 'KH-DMD', room: "Lion's Head", from: 2, nights: 4, status: 'confirmed', guest: 'Pieter Botha', adults: 2, children: 1, source: 'phone' },
  { ref: 'KH-DME', room: 'Signal Hill', from: 1, nights: 3, status: 'hold', guest: 'Lerato Dube', adults: 2, children: 0, source: 'phone' },
  { ref: 'KH-DMF', room: 'The Loft', from: 4, nights: 5, status: 'confirmed', guest: 'The Naidoo family', adults: 2, children: 2, source: 'website' },
  { ref: 'KH-DMH', room: 'Buchu', from: 3, nights: 2, status: 'enquiry', guest: 'Claire Dubois', adults: 2, children: 0, source: 'email' },
  { ref: 'KH-DMJ', room: 'Erica', from: -3, nights: 3, status: 'checked_out', guest: 'Sipho Ndlovu', adults: 1, children: 0, source: 'direct' },
];

/**
 * Guest profiles behind the demo bookings, so Today has moments to show: an
 * in-house guest with a birthday tomorrow, returning VIPs arriving on their
 * anniversary. Occasion dates are offsets from the seed day, fixed the first
 * time a profile is seeded. No identity numbers or health notes: demo data
 * never needs them, and an unconsented allergy note would be wrong even here.
 */
const DEMO_GUESTS: Record<string, { email: string; preferred?: string; vip?: string; country?: string; preferences?: string[]; tags?: string[];
  occasions?: { kind: string; offset: number; year?: number; note?: string }[] }> = {
  'Thandi Mokoena': { email: 'thandi.mokoena@guest.test', preferred: 'Thandi', country: 'ZA', preferences: ['Feather pillows', 'Still water, room temperature'],
    occasions: [{ kind: 'birthday', offset: 1, year: 1988, note: 'Loves a fynbos-honey cake' }] },
  'James and Ana Whitfield': { email: 'whitfield@guest.test', preferred: 'James and Ana', vip: 'Fourth stay. Ask for the Fynbos room.', country: 'GB',
    preferences: ['Turn-down at 20:00', 'Rooibos, no milk'], tags: ['Returning'], occasions: [{ kind: 'anniversary', offset: 1, year: 2016 }] },
  'Pieter Botha': { email: 'pieter.botha@guest.test', country: 'ZA', preferences: ['Early breakfast, 06:30'] },
  'Lerato Dube': { email: 'lerato.dube@guest.test', country: 'ZA' },
  'The Naidoo family': { email: 'naidoo.family@guest.test', vip: 'Family reunion in the Loft.', country: 'ZA', preferences: ['Cot in the second bedroom'] },
  'Claire Dubois': { email: 'claire.dubois@guest.test', country: 'FR', tags: ['Press'] },
  'Sipho Ndlovu': { email: 'sipho.ndlovu@guest.test', country: 'ZA', tags: ['Returning'] },
};

async function main() {
  await dataSource.initialize();
  const q = <T = any>(sql: string, params: unknown[] = []): Promise<T[]> => dataSource.query(sql, params).then(rowsOf<T>);

  let [vendor] = await q<{ id: string }>(`SELECT id FROM vendors WHERE slug = $1`, [KLOOF_HOUSE.slug]);
  if (!vendor) {
    [vendor] = await q<{ id: string }>(
      `INSERT INTO vendors (name, slug, type, default_currency, config)
       VALUES ($1, $2, $3, 'ZAR', jsonb_build_object('branding', $4::jsonb)) RETURNING id`,
      [KLOOF_HOUSE.name, KLOOF_HOUSE.slug, KLOOF_HOUSE.type, JSON.stringify(KLOOF_HOUSE.branding)],
    );
  }

  for (const s of STAFF) {
    await q(
      `INSERT INTO users (name, email, phone) VALUES ($1, $2, $3)
       ON CONFLICT (email) DO NOTHING`,
      [s.name, s.email, s.phone],
    );
    const [u] = await q<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [s.email]);
    await q(
      `INSERT INTO memberships (vendor_id, user_id, role, status, scope)
       VALUES ($1, $2, $3, 'active', '{}')
       ON CONFLICT (vendor_id, user_id) DO NOTHING`,
      [vendor.id, u.id, s.role],
    );
  }

  // ---- Property, room types, rooms (natural keys: names, as the unique indexes are) ----
  let [property] = await q<{ id: string }>(
    `SELECT id FROM properties WHERE vendor_id = $1 AND lower(name) = lower($2) AND deleted_at IS NULL`,
    [vendor.id, PROPERTY.name],
  );
  if (!property) {
    [property] = await q<{ id: string }>(
      `INSERT INTO properties (vendor_id, name, type, description, address, email, phone)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7) RETURNING id`,
      [vendor.id, PROPERTY.name, PROPERTY.type, PROPERTY.description, JSON.stringify(PROPERTY.address), PROPERTY.email, PROPERTY.phone],
    );
  }
  let rooms = 0;
  for (const [i, t] of ROOM_TYPES.entries()) {
    let [type] = await q<{ id: string }>(
      `SELECT id FROM room_types WHERE property_id = $1 AND lower(name) = lower($2) AND deleted_at IS NULL`,
      [property.id, t.name],
    );
    if (!type) {
      [type] = await q<{ id: string }>(
        `INSERT INTO room_types (vendor_id, property_id, name, code, description, max_occupancy, max_adults,
                                 max_children, bed_configuration, amenities, size_sqm, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12) RETURNING id`,
        [vendor.id, property.id, t.name, t.code, t.description, t.maxOccupancy, t.maxAdults, t.maxChildren,
          JSON.stringify(t.beds), t.amenities, t.sizeSqm, i],
      );
    }
    for (const name of t.rooms) {
      rooms += 1;
      const [exists] = await q(`SELECT 1 FROM rooms WHERE property_id = $1 AND lower(name) = lower($2) AND deleted_at IS NULL`, [
        property.id,
        name,
      ]);
      if (!exists) {
        await q(
          `INSERT INTO rooms (vendor_id, property_id, room_type_id, name, floor, sort_order) VALUES ($1, $2, $3, $4, $5, $6)`,
          [vendor.id, property.id, type.id, name, t.code === 'GR' ? 'Ground' : t.code === 'MS' ? 'First' : 'Second', rooms],
        );
      }
    }
  }

  // ---- Rates: policies, plans, seasons, prices (natural keys: names; prices are written once per cell, so a re-seed never overwrites an owner's edits) ----
  await q(`UPDATE properties SET tourism_levy_bps = $2 WHERE id = $1`, [property.id, RATES.levyBps]);
  // Day 10: half the stay as a deposit and a R2 000 damage hold, set once so an owner's own terms survive a re-seed.
  await q(
    `UPDATE properties SET deposit_bps = 5000, damage_hold_cents = 200000
      WHERE id = $1 AND deposit_bps = 0 AND damage_hold_cents = 0`, [property.id]);
  // Day 11: invoicing details, so checkout issues a tax invoice. The VAT number is a made-up demo one; set once.
  await q(
    `UPDATE properties SET legal_name = 'Kloof House Hospitality (Pty) Ltd', vat_number = '4999999990',
            registration_number = '2021/000000/07', invoice_prefix = 'KH'
      WHERE id = $1 AND legal_name IS NULL AND vat_number IS NULL`, [property.id]);
  // Day 14: the booking site, online, once; an owner's own wording survives a re-seed.
  const [site] = await q(
    `INSERT INTO booking_sites (vendor_id, property_id, enabled, slug, headline, intro, terms, payment, hold_minutes)
     VALUES ($1, $2, true, 'kloof-house', $3, $4, $5, 'deposit', 30)
     ON CONFLICT (property_id) DO NOTHING RETURNING id`,
    [vendor.id, property.id, 'A quiet house at the head of the valley',
      'Seven rooms in a restored 1890s homestead, with a walled garden, a library fire and breakfast from the farm next door.',
      'A deposit of half the stay secures your booking; the balance is settled on arrival. Check-in from 14:00, check-out by 10:00. Children of all ages are welcome. No smoking indoors. Pets by arrangement.']);
  const policyIds: Record<string, string> = {};
  for (const p of RATES.policies) {
    let [row] = await q<{ id: string }>(
      `SELECT id FROM cancellation_policies WHERE property_id = $1 AND lower(name) = lower($2) AND deleted_at IS NULL`, [property.id, p.name]);
    if (!row) {
      [row] = await q<{ id: string }>(
        `INSERT INTO cancellation_policies (vendor_id, property_id, name, description, non_refundable, tiers)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb) RETURNING id`,
        [vendor.id, property.id, p.name, p.description, p.nonRefundable, JSON.stringify(p.tiers)]);
    }
    policyIds[p.name] = row.id;
  }
  const seasonIds: Record<string, string> = {};
  for (const s of RATES.seasons) {
    let [row] = await q<{ id: string }>(`SELECT id FROM seasons WHERE property_id = $1 AND name = $2`, [property.id, s.name]);
    if (!row) {
      [row] = await q<{ id: string }>(
        `INSERT INTO seasons (vendor_id, property_id, name, start_date, end_date, priority, min_stay, closed_to_arrival)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [vendor.id, property.id, s.name, s.start, s.end, s.priority, s.minStay, s.cta]);
    }
    seasonIds[s.name] = row.id;
  }
  const types = await q<{ id: string; code: string }>(`SELECT id, code FROM room_types WHERE property_id = $1 AND deleted_at IS NULL`, [property.id]);
  let prices = 0;
  for (const plan of RATES.plans) {
    let [row] = await q<{ id: string }>(
      `SELECT id FROM rate_plans WHERE property_id = $1 AND lower(name) = lower($2) AND deleted_at IS NULL`, [property.id, plan.name]);
    if (!row) {
      [row] = await q<{ id: string }>(
        `INSERT INTO rate_plans (vendor_id, property_id, name, code, meal_plan, cancellation_policy_id, sort_order)
         VALUES ($1, $2, $3, $4, 'bed_and_breakfast', $5, $6) RETURNING id`,
        [vendor.id, property.id, plan.name, plan.code, policyIds[plan.policy], plan.sort]);
    }
    for (const t of types) {
      const rack = RATES.base[t.code];
      if (!rack) continue;
      const cells: Array<[string | null, number]> = [[null, rack]];
      for (const s of RATES.seasons) if (s.uplift) cells.push([seasonIds[s.name], rack * s.uplift]);
      for (const [seasonId, rand] of cells) {
        // Whole rand: a rack rate of R3 599.99 reads like a supermarket, not a boutique house.
        const cents = Math.round(rand * plan.factor) * 100;
        await q(
          `INSERT INTO rate_prices (vendor_id, property_id, rate_plan_id, room_type_id, season_id, nightly_cents,
                                    base_occupancy, extra_adult_cents, extra_child_cents)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (rate_plan_id, room_type_id, season_id) DO NOTHING`,
          [vendor.id, property.id, row.id, t.id, seasonId, cents, RATES.baseOccupancy[t.code], RATES.extraAdult * 100, RATES.extraChild * 100]);
        prices += 1;
      }
    }
  }

  // ---- Demo bookings (fixed references; skipped if present or if they would double-book) ----
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const day = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  const [bb] = await q<{ id: string }>(`SELECT id FROM rate_plans WHERE property_id = $1 AND code = 'BB' AND deleted_at IS NULL`, [property.id]);
  let stays = 0;
  for (const d of DEMO_STAYS) {
    const [exists] = await q(`SELECT 1 FROM reservations WHERE vendor_id = $1 AND reference = $2`, [vendor.id, d.ref]);
    if (exists) continue;
    const [room] = await q<{ id: string; room_type_id: string; code: string }>(
      `SELECT r.id, r.room_type_id, t.code FROM rooms r JOIN room_types t ON t.id = r.room_type_id
        WHERE r.property_id = $1 AND r.name = $2 AND r.deleted_at IS NULL`, [property.id, d.room]);
    if (!room) continue;
    // Rack rate x nights: a demo figure, not a quote (quote stays null so nobody mistakes it for one).
    const total = (RATES.base[room.code] ?? 3000) * d.nights * 100;
    try {
      const [{ id }] = await q<{ id: string }>(
        `INSERT INTO reservations (vendor_id, property_id, room_id, room_type_id, rate_plan_id, reference, status, check_in, check_out,
                                   adults, children, guest_name, source, total_cents, hold_expires_at, confirmed_at, checked_in_at, checked_out_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
                 CASE WHEN $7 = 'hold' THEN now() + interval '7 days' END,
                 CASE WHEN $7 IN ('confirmed','checked_in','checked_out') THEN now() END,
                 CASE WHEN $7 IN ('checked_in','checked_out') THEN now() END,
                 CASE WHEN $7 = 'checked_out' THEN now() END)
         RETURNING id`,
        [vendor.id, property.id, room.id, room.room_type_id, bb?.id ?? null, d.ref, d.status, day(d.from), day(d.from + d.nights),
          d.adults, d.children, d.guest, d.source, total]);
      await q(`INSERT INTO reservation_events (vendor_id, reservation_id, from_status, to_status, note) VALUES ($1, $2, NULL, $3, 'Demo booking')`,
        [vendor.id, id, d.status]);
      stays += 1;
    } catch (e: any) {
      if (e?.code !== '23P01') throw e;
      console.log(`Skipped demo booking ${d.ref}: ${d.room} is already booked on those nights.`);
    }
  }

  // ---- Demo history (Day 16): four months back, two ahead, for Reports and stay histories; added once ----
  let history = 0;
  const [hasHistory] = await q(`SELECT 1 FROM reservations WHERE vendor_id = $1 AND reference LIKE 'KH-H%' LIMIT 1`, [vendor.id]);
  if (!hasHistory) {
    const roomRows = await q<{ id: string; name: string; room_type_id: string; code: string; max_occupancy: number; max_adults: number | null; max_children: number | null }>(
      `SELECT r.id, r.name, r.room_type_id, t.code, t.max_occupancy, t.max_adults, t.max_children FROM rooms r JOIN room_types t ON t.id = r.room_type_id
        WHERE r.property_id = $1 AND r.deleted_at IS NULL ORDER BY r.name`, [property.id]);
    // Rack rate with the seeded seasons' uplift: a demo figure, not a quote.
    const nightly = (code: string, date: string) => {
      const base = RATES.base[code] ?? 3000;
      const season = RATES.seasons.filter((x) => x.uplift && date >= x.start && date <= x.end).sort((a, b) => b.priority - a.priority)[0];
      return Math.round(base * (season?.uplift ?? 1));
    };
    const plan = demoHistory({
      today,
      rooms: roomRows.map((r) => ({ name: r.name, code: r.code, maxAdults: r.max_adults ?? r.max_occupancy, maxChildren: r.max_children ?? 0 })),
      nightly,
    });
    for (const h of plan) {
      const room = roomRows.find((r) => r.name === h.room)!;
      let [g] = await q<{ id: string }>(`SELECT id FROM guests WHERE vendor_id = $1 AND email = $2`, [vendor.id, h.guest.email]);
      if (!g) [g] = await q<{ id: string }>(`INSERT INTO guests (vendor_id, name, email) VALUES ($1, $2, $3) RETURNING id`, [vendor.id, h.guest.name, h.guest.email]);
      const booked = `${h.checkIn}T09:00:00+02:00`;
      try {
        const [{ id }] = await q<{ id: string }>(
          `INSERT INTO reservations (vendor_id, property_id, room_id, room_type_id, rate_plan_id, reference, status, check_in, check_out,
                                     adults, children, guest_name, guest_email, guest_id, source, total_cents, created_at, confirmed_at,
                                     checked_in_at, checked_out_at, cancelled_at, cancellation_reason)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16,
                   $17::timestamptz - make_interval(days => $18), $17::timestamptz - make_interval(days => $18),
                   CASE WHEN $7 = 'checked_out' THEN $8::date + time '14:00' END,
                   CASE WHEN $7 = 'checked_out' THEN $9::date + time '10:00' END,
                   CASE WHEN $7 = 'cancelled' THEN $17::timestamptz - make_interval(days => $18 / 2) END,
                   CASE WHEN $7 = 'cancelled' THEN 'Demo: plans changed' END)
           RETURNING id`,
          [vendor.id, property.id, room.id, room.room_type_id, bb?.id ?? null, h.ref, h.status, h.checkIn, h.checkOut,
            h.adults, h.children, h.guest.name, h.guest.email, g.id, h.source, h.totalCents, booked, h.leadDays]);
        await q(`INSERT INTO reservation_events (vendor_id, reservation_id, from_status, to_status, note) VALUES ($1, $2, NULL, $3, 'Demo history')`,
          [vendor.id, id, h.status]);
        history += 1;
      } catch (e: any) {
        // A real booking already on those nights wins; the demo never forces one.
        if (e?.code !== '23P01') throw e;
      }
    }
  }

  // ---- Guest profiles for the demo bookings (by email; occasions once per kind) ----
  let guests = 0;
  let filled = 0;
  for (const d of DEMO_STAYS) {
    const g = DEMO_GUESTS[d.guest];
    if (!g) continue;
    let [profile] = await q<{ id: string }>(`SELECT id FROM guests WHERE vendor_id = $1 AND email = $2`, [vendor.id, g.email]);
    if (!profile) {
      // A database migrated before guests existed already has a bare profile
      // per demo booking (the migration's backfill); dress that one up rather
      // than leaving it orphaned beside a new one.
      [profile] = await q<{ id: string }>(
        `UPDATE guests g SET preferred_name = $3, email = $4, country = $5, vip = $6, vip_note = $7, preferences = $8, tags = $9
           FROM reservations r
          WHERE r.vendor_id = $1 AND r.reference = $2 AND g.id = r.guest_id AND g.email IS NULL
          RETURNING g.id`,
        [vendor.id, d.ref, g.preferred ?? null, g.email, g.country ?? null, !!g.vip, g.vip ?? null, g.preferences ?? [], g.tags ?? []]);
      if (profile) filled += 1;
    }
    if (!profile) {
      [profile] = await q<{ id: string }>(
        `INSERT INTO guests (vendor_id, name, preferred_name, email, country, vip, vip_note, preferences, tags)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [vendor.id, d.guest, g.preferred ?? null, g.email, g.country ?? null, !!g.vip, g.vip ?? null, g.preferences ?? [], g.tags ?? []]);
      guests += 1;
    }
    for (const o of g.occasions ?? []) {
      const [has] = await q(`SELECT 1 FROM guest_occasions WHERE guest_id = $1 AND kind = $2`, [profile.id, o.kind]);
      if (has) continue;
      const on = day(d.from + o.offset);
      await q(`INSERT INTO guest_occasions (vendor_id, guest_id, kind, month, day, year, note) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [vendor.id, profile.id, o.kind, Number(on.slice(5, 7)), Number(on.slice(8, 10)), o.year ?? null, o.note ?? null]);
    }
    await q(`UPDATE reservations SET guest_id = $3, guest_email = COALESCE(guest_email, $4)
              WHERE vendor_id = $1 AND reference = $2 AND (guest_id IS NULL OR guest_id <> $3)`,
      [vendor.id, d.ref, profile.id, g.email]);
  }

  // ---- Housekeeping (Day 12): a morning's worth of state, set once ----
  // Only on a property with no room history yet, so a re-seed never undoes
  // what housekeeping has done since. Erica's guest left today, Fynbos is
  // still dirty for today's arrival, Buchu is out of order on a ticket and
  // Protea has a small fault reported.
  const [hkSeeded] = await q(`SELECT 1 FROM room_status_events WHERE property_id = $1 LIMIT 1`, [property.id]);
  let hk = false;
  if (!hkSeeded) {
    const roomId = async (name: string) =>
      (await q<{ id: string }>(`SELECT id FROM rooms WHERE property_id = $1 AND name = $2 AND deleted_at IS NULL`, [property.id, name]))[0]?.id;
    const [maint] = await q<{ id: string }>(`SELECT id FROM users WHERE email = 'maintenance@demo.test'`);
    const [desk] = await q<{ id: string }>(`SELECT id FROM users WHERE email = 'frontdesk@demo.test'`);
    const event = (room: string, from: string, to: string, reason: string, ticket: string | null = null) => q(
      `INSERT INTO room_status_events (vendor_id, property_id, room_id, from_status, to_status, reason, ticket_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`, [vendor.id, property.id, room, from, to, reason, ticket]);
    for (const [name, reason] of [['Erica', 'Guest checked out'], ['Fynbos', 'Demo: not yet turned around']] as const) {
      const id = await roomId(name);
      if (!id) continue;
      await q(`UPDATE rooms SET hk_status = 'dirty', hk_status_at = now() WHERE id = $1`, [id]);
      await event(id, 'clean', 'dirty', reason);
    }
    const erica = await roomId('Erica');
    if (erica) {
      const [stay] = await q<{ id: string }>(`SELECT id FROM reservations WHERE vendor_id = $1 AND reference = 'KH-DMJ'`, [vendor.id]);
      await q(`INSERT INTO housekeeping_tasks (vendor_id, property_id, room_id, kind, due_date, reservation_id, priority)
               VALUES ($1, $2, $3, 'departure_clean', $4::date, $5, 'high') ON CONFLICT DO NOTHING`,
        [vendor.id, property.id, erica, today, stay?.id ?? null]);
    }
    const buchu = await roomId('Buchu');
    if (buchu) {
      const [t] = await q<{ id: string }>(
        `INSERT INTO maintenance_tickets (vendor_id, property_id, room_id, title, description, priority, assigned_user_id, takes_room_out_of_order, reported_by)
         VALUES ($1, $2, $3, 'Shower mixer leaking', 'Water behind the tiles; plumber booked.', 'urgent', $4, true, $5) RETURNING id`,
        [vendor.id, property.id, buchu, maint?.id ?? null, desk?.id ?? null]);
      await q(`UPDATE rooms SET hk_status = 'out_of_order', hk_status_at = now(), out_of_order_reason = 'Shower mixer leaking',
                      out_of_order_until = $2::date, out_of_order_ticket_id = $3 WHERE id = $1`, [buchu, day(2), t.id]);
      await event(buchu, 'clean', 'out_of_order', 'Shower mixer leaking', t.id);
    }
    const protea = await roomId('Protea');
    if (protea) {
      await q(`INSERT INTO maintenance_tickets (vendor_id, property_id, room_id, title, priority, reported_by)
               VALUES ($1, $2, $3, 'Bedside lamp flickers', 'low', $4)`, [vendor.id, property.id, protea, desk?.id ?? null]);
    }
    hk = true;
  }

  // ---- Guest messaging (Day 13): the default templates, and one thread ----
  // The API gives a property these templates the first time its templates
  // are opened; seeding them means automations run on a fresh seed too.
  let templates = 0;
  for (const t of DEFAULT_TEMPLATES) {
    const [row] = await q(
      `INSERT INTO message_templates (vendor_id, property_id, name, trigger, offset_days, send_hour, subject, body, active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT DO NOTHING RETURNING id`,
      [vendor.id, property.id, t.name, t.trigger, t.offsetDays, t.sendHour, t.subject, t.body, t.active]);
    if (row) templates++;
  }
  // The Whitfields (arriving today) were sent the pre-arrival note three days
  // ago and have replied, so the inbox opens on an unread guest. Set once,
  // only on a property with no conversations yet.
  const [convSeeded] = await q(`SELECT 1 FROM conversations WHERE property_id = $1 LIMIT 1`, [property.id]);
  let thread = false;
  if (!convSeeded) {
    const [w] = await q<{ id: string; guest_id: string; reference: string; check_in: string; check_out: string; adults: number; children: number; room_type: string }>(
      `SELECT r.id, r.guest_id, r.reference, to_char(r.check_in, 'YYYY-MM-DD') AS check_in, to_char(r.check_out, 'YYYY-MM-DD') AS check_out,
              r.adults, r.children, t.name AS room_type
         FROM reservations r JOIN room_types t ON t.id = r.room_type_id
        WHERE r.vendor_id = $1 AND r.reference = 'KH-DMC' AND r.guest_id IS NOT NULL`, [vendor.id]);
    const [pre] = await q<{ id: string; subject: string; body: string }>(
      `SELECT id, subject, body FROM message_templates WHERE property_id = $1 AND trigger = 'pre_arrival' ORDER BY created_at LIMIT 1`, [property.id]);
    const [pp] = await q<{ name: string; phone: string | null; email: string | null; cin: string; cout: string }>(
      `SELECT name, phone, email, check_in_time::text AS cin, check_out_time::text AS cout FROM properties WHERE id = $1`, [property.id]);
    if (w && pre && pp) {
      const vars = stayVars({
        guestName: 'James and Ana Whitfield', preferredName: 'James and Ana', propertyName: pp.name,
        propertyPhone: pp.phone, propertyEmail: pp.email, reference: w.reference, checkIn: w.check_in,
        checkOut: w.check_out, checkInTime: pp.cin, checkOutTime: pp.cout, roomType: w.room_type, adults: w.adults, children: w.children,
      });
      const token = Array.from({ length: 20 }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');
      const reply = 'Thank you! We land at 13:00, so should be with you by three. It is our anniversary on the 2nd; could we have a table for two somewhere with a view?';
      const [c] = await q<{ id: string }>(
        `INSERT INTO conversations (vendor_id, property_id, guest_id, reply_token, last_message_at, last_message_preview, last_inbound_at, created_at)
         VALUES ($1, $2, $3, $4, now() - interval '2 hours', $5, now() - interval '2 hours', now() - interval '3 days') RETURNING id`,
        [vendor.id, property.id, w.guest_id, token, preview(reply)]);
      await q(
        `INSERT INTO messages (vendor_id, conversation_id, reservation_id, direction, channel, status, template_id, automation, recipient,
                               subject, body, attempts, sent_at, created_at)
         VALUES ($1, $2, $3, 'out', 'email', 'sent', $4, true, 'whitfield@guest.test', $5, $6,
                 '[{"channel":"email","to":"whitfield@guest.test","ok":true}]', now() - interval '3 days', now() - interval '3 days')`,
        [vendor.id, c.id, w.id, pre.id, renderTemplate(pre.subject, vars), renderTemplate(pre.body, vars).trim()]);
      await q(
        `INSERT INTO messages (vendor_id, conversation_id, reservation_id, direction, channel, status, recipient, subject, body, created_at)
         VALUES ($1, $2, $3, 'in', 'email', 'received', 'whitfield@guest.test', $4, $5, now() - interval '2 hours')`,
        [vendor.id, c.id, w.id, `Re: ${renderTemplate(pre.subject, vars)}`, reply]);
      thread = true;
    }
  }

  // ---- Chart of accounts (the API also creates it on first posting; here so the books page is never empty) ----
  for (const a of Object.values(CHART)) {
    await q(`INSERT INTO accounts (vendor_id, code, name, type) VALUES ($1, $2, $3, $4) ON CONFLICT (vendor_id, code) DO NOTHING`,
      [vendor.id, a.code, a.name, a.type]);
  }

  console.log(`Seeded ${KLOOF_HOUSE.name} (${vendor.id}) with ${STAFF.map((s) => s.email).join(', ')}; ${ROOM_TYPES.length} room types, ${rooms} rooms; ${RATES.plans.length} rate plans, ${prices} prices; ${stays} new demo bookings, ${history ? `${history} past and future demo stays, ` : ''}${guests} new guest profiles, ${filled} filled in${hk ? '; housekeeping demo state' : ''}; ${templates} message templates${thread ? '; a demo guest thread' : ''}${site ? '; the booking site, online' : ''}`);
  await dataSource.destroy();
}

main().catch(async (e) => {
  console.error(e);
  if (dataSource.isInitialized) await dataSource.destroy();
  process.exit(1);
});
