import { Entity, Column, Index } from 'typeorm';
import { TenantEntity } from '@common/base.entity';

export type AccountType = 'asset' | 'liability' | 'income' | 'expense' | 'equity';

/** Chart-of-accounts node; each property gets its own chart (Day 9). */
@Entity('accounts')
@Index(['vendorId', 'code'], { unique: true })
export class Account extends TenantEntity {
  @Column() code: string;
  @Column() name: string;
  @Column({ type: 'text' }) type: AccountType;
}
