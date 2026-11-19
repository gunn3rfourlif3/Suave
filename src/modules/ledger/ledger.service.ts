import { BadRequestException, Injectable } from '@nestjs/common';
import { TenantContextService } from '@common/tenancy/tenant-context.service';
import { rowsOf } from '@common/database/rows';
import { ACCOUNT_KEYS, AccountKey, CHART, debitNormal, keyForCode } from './chart';
import { EMPTY_STATE, FolioState, Line } from './folio.engine';

/**
 * The books: the chart of accounts and the lines posted to it. Everything
 * here runs on the request's RLS transaction, so a vendor only ever reads and
 * writes its own books, and the database refuses an unbalanced transaction at
 * commit whatever a caller gets wrong.
 */
@Injectable()
export class LedgerService {
  constructor(private readonly tenant: TenantContextService) {}

  private q<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.tenant.getManager().query(sql, params).then(rowsOf<T>);
  }

  private vendor(): string {
    const v = this.tenant.vendorId;
    if (!v) throw new BadRequestException('Sign in to a property to see its books.');
    return v;
  }

  /** The vendor's account ids by key, creating any missing accounts of the chart. */
  async accountIds(): Promise<Record<AccountKey, string>> {
    const vendorId = this.vendor();
    const read = async () => {
      const rows = await this.q<{ id: string; code: string }>(`SELECT id, code FROM accounts WHERE vendor_id = $1`, [vendorId]);
      const ids: Partial<Record<AccountKey, string>> = {};
      for (const r of rows) {
        const k = keyForCode(r.code);
        if (k) ids[k] = r.id;
      }
      return ids;
    };
    let ids = await read();
    const missing = ACCOUNT_KEYS.filter((k) => !ids[k]);
    if (missing.length) {
      for (const k of missing) {
        await this.q(
          `INSERT INTO accounts (vendor_id, code, name, type) VALUES ($1, $2, $3, $4)
           ON CONFLICT (vendor_id, code) DO NOTHING`,
          [vendorId, CHART[k].code, CHART[k].name, CHART[k].type],
        );
      }
      ids = await read();
    }
    return ids as Record<AccountKey, string>;
  }

  /**
   * One balanced transaction. The deferred trigger checks the balance at
   * commit; checking here too turns a bug into a clear 500 at the line that
   * caused it rather than a failed commit with no context.
   */
  async write(transactionId: string, lines: Line[], o: { memo: string; entityRef: string; postedAt?: Date }): Promise<void> {
    const debit = lines.reduce((s, l) => s + l.debit, 0);
    const credit = lines.reduce((s, l) => s + l.credit, 0);
    if (debit !== credit) throw new Error(`Unbalanced ledger transaction: debits ${debit} <> credits ${credit}`);
    if (!lines.length) return;
    const ids = await this.accountIds();
    const vendorId = this.vendor();
    for (const l of lines) {
      await this.q(
        `INSERT INTO ledger_entries (vendor_id, transaction_id, account_id, debit_cents, credit_cents, memo, entity_ref, posted_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8::timestamptz, now()))`,
        [vendorId, transactionId, ids[l.account], l.debit, l.credit, o.memo, o.entityRef, o.postedAt ?? null],
      );
    }
  }

  /** What the ledger holds for one folio (or anything else posted under an entity ref). */
  async stateOf(entityRef: string): Promise<FolioState> {
    const rows = await this.q<{ code: string; debit: string; credit: string }>(
      `SELECT a.code, sum(le.debit_cents) AS debit, sum(le.credit_cents) AS credit
         FROM ledger_entries le JOIN accounts a ON a.id = le.account_id
        WHERE le.entity_ref = $1
        GROUP BY a.code`,
      [entityRef],
    );
    const s = { ...EMPTY_STATE };
    for (const r of rows) {
      const k = keyForCode(r.code);
      const d = Number(r.debit), c = Number(r.credit);
      if (k === 'guestLedger') s.receivable = d - c;
      if (k === 'deferredRevenue') s.deferred = c - d;
      if (k === 'depositsHeld') s.depositHeld = c - d;
    }
    return s;
  }

  /** The chart with each account's balance, signed the way the account normally runs. */
  async trialBalance(o: { to?: string } = {}) {
    await this.accountIds();
    const rows = await this.q<{ code: string; name: string; type: any; debit: string; credit: string }>(
      `SELECT a.code, a.name, a.type,
              COALESCE(sum(le.debit_cents), 0) AS debit, COALESCE(sum(le.credit_cents), 0) AS credit
         FROM accounts a
         LEFT JOIN ledger_entries le ON le.account_id = a.id AND ($1::date IS NULL OR le.posted_at < $1::date + 1)
        WHERE a.deleted_at IS NULL
        GROUP BY a.id
        ORDER BY a.code`,
      [o.to ?? null],
    );
    const accounts = rows.map((r) => {
      const debitCents = Number(r.debit), creditCents = Number(r.credit);
      return {
        key: keyForCode(r.code) ?? null, code: r.code, name: r.name, type: r.type, debitCents, creditCents,
        balanceCents: debitNormal(r.type) ? debitCents - creditCents : creditCents - debitCents,
      };
    });
    const debitCents = accounts.reduce((s, a) => s + a.debitCents, 0);
    const creditCents = accounts.reduce((s, a) => s + a.creditCents, 0);
    return { accounts, debitCents, creditCents, balanced: debitCents === creditCents };
  }
}
