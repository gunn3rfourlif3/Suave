import 'reflect-metadata';
import dataSource from '../src/common/database/data-source';

/**
 * Demo seed: one property, "Kloof House", and its staff logins.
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

  console.log(`Seeded ${KLOOF_HOUSE.name} (${vendor.id}) with ${STAFF.map((s) => s.email).join(', ')}`);
  await dataSource.destroy();
}

main().catch(async (e) => {
  console.error(e);
  if (dataSource.isInitialized) await dataSource.destroy();
  process.exit(1);
});
