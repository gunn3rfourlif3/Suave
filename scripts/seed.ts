import 'reflect-metadata';
import dataSource from '../src/common/database/data-source';

/**
 * Demo seed: one property, "Kloof House", its staff logins, and its rooms.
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

  console.log(`Seeded ${KLOOF_HOUSE.name} (${vendor.id}) with ${STAFF.map((s) => s.email).join(', ')}; ${ROOM_TYPES.length} room types, ${rooms} rooms`);
  await dataSource.destroy();
}

main().catch(async (e) => {
  console.error(e);
  if (dataSource.isInitialized) await dataSource.destroy();
  process.exit(1);
});
