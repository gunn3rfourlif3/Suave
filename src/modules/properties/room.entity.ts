import { Entity, Column } from 'typeorm';
import { TenantEntity } from '@common/base.entity';

/** One bookable unit: a hotel room, or a whole villa sold as one. */
@Entity('rooms')
export class Room extends TenantEntity {
  @Column('uuid', { name: 'property_id' }) propertyId: string;
  @Column('uuid', { name: 'room_type_id' }) roomTypeId: string;
  @Column() name: string;
  @Column({ type: 'varchar', nullable: true }) floor?: string | null;
  @Column({ type: 'text', nullable: true }) notes?: string | null;
  /** Off sale when false; reservations and history stay. */
  @Column({ default: true }) active: boolean;
  @Column({ name: 'sort_order', type: 'int', default: 0 }) sortOrder: number;
}
