import {
  Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn,
} from 'typeorm';

/**
 * The tenant. In Suave a vendor is one owner-operated business — a boutique
 * hotel, a villa, a guesthouse or a small portfolio of short-term rentals —
 * with its own brand and booking domain.
 */
export type VendorType = 'boutique_hotel' | 'villa' | 'guesthouse' | 'short_term_rental';

@Entity('vendors')
export class Vendor {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() name: string;
  @Column({ type: 'varchar', nullable: true }) slug?: string;
  @Column({ type: 'text', default: 'boutique_hotel' }) type: VendorType;
  @Column({ default: 'active' }) status: string;

  // White-label and market policy selection (rules live in code; this selects them).
  @Column('jsonb', { default: {} }) config: Record<string, unknown>;
  @Column({ name: 'default_currency', default: 'ZAR' }) defaultCurrency: string;
  @Column({ name: 'custom_domain', nullable: true }) customDomain?: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' }) createdAt: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' }) updatedAt: Date;
}
