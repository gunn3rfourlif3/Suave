import { Entity, Column } from 'typeorm';
import { ImmutableTenantEntity } from '@common/base.entity';
import { centsTransformer } from '@common/database/cents.transformer';

/**
 * Double-entry journal line, append-only. The database refuses UPDATE, DELETE
 * and TRUNCATE, and refuses at commit any transaction whose debits and credits
 * differ. Corrections are new, reversing lines.
 */
@Entity('ledger_entries')
export class LedgerEntry extends ImmutableTenantEntity {
  @Column('uuid', { name: 'transaction_id' }) transactionId: string;
  @Column('uuid', { name: 'account_id' }) accountId: string;
  @Column('bigint', { name: 'debit_cents', default: 0, transformer: centsTransformer }) debitCents: number;
  @Column('bigint', { name: 'credit_cents', default: 0, transformer: centsTransformer }) creditCents: number;
  @Column({ type: 'char', length: 3, default: 'ZAR' }) currency: string;
  @Column({ type: 'text', nullable: true }) memo?: string;
  @Column({ name: 'entity_ref', type: 'varchar', nullable: true }) entityRef?: string;
  @Column({ name: 'posted_at', type: 'timestamptz' }) postedAt: Date;
}
