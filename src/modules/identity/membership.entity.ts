import { Entity, Column, Index } from 'typeorm';
import { TenantEntity } from '@common/base.entity';

/**
 * Staff roles only. Guests are not app users in v1: they are reached by email
 * and WhatsApp and book through the public site, so giving them a membership
 * would hand an outsider a JWT for no feature that needs one.
 */
export type Role =
  | 'platform_admin' | 'vendor_owner' | 'manager' | 'front_desk' | 'housekeeping' | 'maintenance';

/**
 * 'active'  — the user can sign in and use the app for this vendor.
 * 'pending' — invited but not yet granted access. Excluded from login resolution.
 */
export type MembershipStatus = 'active' | 'pending';

@Entity('memberships')
@Index(['vendorId', 'userId'], { unique: true })
export class Membership extends TenantEntity {
  @Column('uuid', { name: 'user_id' }) userId: string;
  @Column({ type: 'text' }) role: Role;
  @Column({ type: 'text', default: 'active' }) status: MembershipStatus;
  // e.g. { properties: [uuid], permissions: ['billing:read'] }
  @Column('jsonb', { default: {} }) scope: Record<string, unknown>;
}
