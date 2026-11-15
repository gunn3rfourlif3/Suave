import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A ledger line may only post to an account of its own property.
 *
 * RLS checks the line's vendor_id, but a foreign key is checked by Postgres
 * itself, beneath RLS: with only `account_id -> accounts(id)`, a line written
 * under property A could reference property B's account if the uuid were
 * known, and B's books would silently include A's money. A composite key makes
 * that impossible rather than merely unlikely.
 *
 * Found by the 2026-11-14 debug pass; a new migration rather than an edit,
 * because the initial schema has already been applied.
 */
export class LedgerAccountSameVendor1763200000000 implements MigrationInterface {
  name = 'LedgerAccountSameVendor1763200000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE UNIQUE INDEX "uq_accounts_id_vendor" ON "accounts" ("id", "vendor_id");`);
    await q.query(`ALTER TABLE "ledger_entries" DROP CONSTRAINT "ledger_entries_account_id_fkey";`);
    await q.query(`
      ALTER TABLE "ledger_entries"
        ADD CONSTRAINT "fk_ledger_account_same_vendor"
        FOREIGN KEY ("account_id", "vendor_id") REFERENCES "accounts" ("id", "vendor_id");`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "ledger_entries" DROP CONSTRAINT "fk_ledger_account_same_vendor";`);
    await q.query(`
      ALTER TABLE "ledger_entries"
        ADD CONSTRAINT "ledger_entries_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts" ("id");`);
    await q.query(`DROP INDEX "uq_accounts_id_vendor";`);
  }
}
