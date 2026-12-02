import 'reflect-metadata';
import dataSource from '../common/database/data-source';
import { rowsOf } from '../common/database/rows';
import { toE164 } from '../common/phone/e164';
import { CHART } from '../modules/ledger/chart';
import { parseOnboardArgs } from './onboard.rules';

/**
 * Sets up a new operator: the vendor, its owner and any staff, and its chart
 * of accounts. Everything after that (properties, rooms, rates, the booking
 * site) the owner does in the app. There is no sign-up screen in v1, so this
 * is how a pilot property is brought on.
 *
 * Runs as the OWNER role (DATABASE_URL), because a vendor does not exist yet
 * for RLS to admit it to. Idempotent: run it again to add staff; nothing that
 * exists is changed, and a role already held is not altered.
 *
 *   production:  docker compose -f deploy/compose.prod.yml --env-file deploy/.env.prod \
 *                  run --rm api node dist/cli/onboard.js --name "…" --slug … --owner …
 *   development: npm run onboard -- --name "…" --slug … --owner …
 */
async function main() {
  const { args, problems } = parseOnboardArgs(process.argv.slice(2));
  if (!args) {
    for (const p of problems) console.error(`  ${p}`);
    console.error('\nUsage: onboard --name "Kloof House" --slug kloof-house --owner owner@example.co.za [--owner-name …] [--owner-phone …] [--type boutique_hotel] [--staff email:role]… [--dry-run]');
    process.exit(2);
  }
  if (args.dryRun) {
    console.log('Dry run, nothing written:', JSON.stringify(args, null, 2));
    return;
  }

  await dataSource.initialize();
  // One connection for the whole transaction: the pool would hand BEGIN and
  // the inserts to different clients, and nothing would roll back together.
  const runner = dataSource.createQueryRunner();
  await runner.connect();
  const q = <T = any>(sql: string, params: unknown[] = []): Promise<T[]> => runner.query(sql, params).then(rowsOf<T>);
  try {
    await runner.startTransaction();
    let created = false;
    let [vendor] = await q<{ id: string; name: string }>(`SELECT id, name FROM vendors WHERE slug = $1`, [args.slug]);
    if (!vendor) {
      [vendor] = await q<{ id: string; name: string }>(
        `INSERT INTO vendors (name, slug, type, default_currency) VALUES ($1, $2, $3, 'ZAR') RETURNING id, name`,
        [args.name, args.slug, args.type],
      );
      created = true;
    } else if (vendor.name !== args.name) {
      console.warn(`Vendor ${args.slug} exists as "${vendor.name}"; its name is left as it is.`);
    }

    const people = [{ ...args.owner, role: 'vendor_owner' as const }, ...args.staff.map((s) => ({ email: s.email, name: null, phone: null, role: s.role }))];
    const report: string[] = [];
    for (const p of people) {
      await q(`INSERT INTO users (email, name, phone) VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING`, [p.email, p.name, toE164(p.phone) ?? null]);
      const [u] = await q<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [p.email]);
      const [m] = await q<{ role: string }>(
        `INSERT INTO memberships (vendor_id, user_id, role, status, scope) VALUES ($1, $2, $3, 'active', '{}')
         ON CONFLICT (vendor_id, user_id) DO NOTHING RETURNING role`,
        [vendor.id, u.id, p.role],
      );
      if (m) report.push(`${p.email} added as ${p.role}`);
      else {
        const [held] = await q<{ role: string }>(`SELECT role FROM memberships WHERE vendor_id = $1 AND user_id = $2`, [vendor.id, u.id]);
        report.push(`${p.email} already works here as ${held?.role}${held?.role !== p.role ? ` (asked for ${p.role}; unchanged)` : ''}`);
      }
    }

    for (const a of Object.values(CHART)) {
      await q(`INSERT INTO accounts (vendor_id, code, name, type) VALUES ($1, $2, $3, $4) ON CONFLICT (vendor_id, code) DO NOTHING`,
        [vendor.id, a.code, a.name, a.type]);
    }
    await runner.commitTransaction();

    console.log(`${created ? 'Created' : 'Found'} ${vendor.name} (${args.slug}, ${vendor.id}).`);
    for (const line of report) console.log(`  ${line}`);
    console.log(`Next: ${args.owner.email} signs in at https://app.${process.env.PLATFORM_DOMAIN ?? '<platform domain>'} and adds the property, rooms and rates.`);
  } catch (e) {
    if (runner.isTransactionActive) await runner.rollbackTransaction().catch(() => undefined);
    throw e;
  } finally {
    await runner.release();
    await dataSource.destroy();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
