import { Entity, Column } from 'typeorm';
import { TenantEntity } from '@common/base.entity';
import { centsTransformer } from '@common/database/cents.transformer';

export const PROPERTY_TYPES = ['boutique_hotel', 'villa', 'guesthouse', 'short_term_rental'] as const;
export type PropertyType = (typeof PROPERTY_TYPES)[number];

export interface PropertyAddress {
  line1?: string;
  line2?: string;
  suburb?: string;
  city?: string;
  province?: string;
  postalCode?: string;
  country?: string;
}

/** One place guests stay. A vendor (the operating business) may run several. */
@Entity('properties')
export class Property extends TenantEntity {
  @Column() name: string;
  @Column({ type: 'text' }) type: PropertyType;
  @Column({ type: 'text', nullable: true }) description?: string | null;
  @Column('jsonb', { default: {} }) address: PropertyAddress;
  @Column({ type: 'varchar', nullable: true }) email?: string | null;
  /** E.164. */
  @Column({ type: 'varchar', nullable: true }) phone?: string | null;
  @Column({ default: 'Africa/Johannesburg' }) timezone: string;
  /** 'HH:MM:SS' as Postgres returns a time column. */
  @Column({ name: 'check_in_time', type: 'time', default: '14:00' }) checkInTime: string;
  @Column({ name: 'check_out_time', type: 'time', default: '10:00' }) checkOutTime: string;
  /** Tourism levy in basis points (100 = 1%), on accommodation excluding VAT. 0 = none. */
  @Column({ name: 'tourism_levy_bps', type: 'int', default: 0 }) tourismLevyBps: number;
  /** Share of the stay asked as a deposit, in basis points (5000 = 50%). 0 = none. */
  @Column({ name: 'deposit_bps', type: 'int', default: 0 }) depositBps: number;
  /** Pre-authorised on the guest's card for damage, VAT not applicable (it is not a sale). 0 = none. */
  @Column({ name: 'damage_hold_cents', type: 'bigint', default: 0, transformer: centsTransformer }) damageHoldCents: number;
  /** The registered business behind the property, for tax invoices. Null: the property's name is used. */
  @Column({ name: 'legal_name', type: 'varchar', nullable: true }) legalName?: string | null;
  /** SA VAT number (10 digits, starting with 4). Null: not a VAT vendor, so documents are invoices, not tax invoices. */
  @Column({ name: 'vat_number', type: 'varchar', nullable: true }) vatNumber?: string | null;
  @Column({ name: 'registration_number', type: 'varchar', nullable: true }) registrationNumber?: string | null;
  /** Starts invoice and credit note numbers (KH-INV-00042). Null: the property's initials. */
  @Column({ name: 'invoice_prefix', type: 'varchar', nullable: true }) invoicePrefix?: string | null;
  @Column({ type: 'text', default: 'active' }) status: 'active' | 'archived';
}
