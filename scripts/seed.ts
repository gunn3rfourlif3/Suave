import 'reflect-metadata';
import dataSource from '../src/common/database/data-source';

/**
 * Demo seed: one property, "Kloof House", its staff logins, rooms and rates.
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

async function main() {
  await dataSource.initialize();
  const q = <T = any>(sql: string, params: unknown[] = []): Promise<T[]> => dataSource.query(sql, params);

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

  console.log(`Seeded ${KLOOF_HOUSE.name} (${vendor.id}) with ${STAFF.map((s) => s.email).join(', ')}; ${ROOM_TYPES.length} room types, ${rooms} rooms; ${RATES.plans.length} rate plans, ${prices} prices`);
  await dataSource.destroy();
}

main().catch(async (e) => {
  console.error(e);
  if (dataSource.isInitialized) await dataSource.destroy();
  process.exit(1);
});
