import { Entity, Column } from 'typeorm';
import { TenantEntity } from '@common/base.entity';
import type { Bed } from './room-type.rules';

/** A kind of room sold at one price and description: "Garden Suite", "The Villa". */
@Entity('room_types')
export class RoomType extends TenantEntity {
  @Column('uuid', { name: 'property_id' }) propertyId: string;
  @Column() name: string;
  /** Short label for the week grid ("GS"); unique per property when set. */
  @Column({ type: 'varchar', nullable: true }) code?: string | null;
  @Column({ type: 'text', nullable: true }) description?: string | null;
  @Column({ name: 'max_occupancy', type: 'int' }) maxOccupancy: number;
  @Column({ name: 'max_adults', type: 'int', nullable: true }) maxAdults?: number | null;
  @Column({ name: 'max_children', type: 'int', nullable: true }) maxChildren?: number | null;
  @Column('jsonb', { name: 'bed_configuration', default: [] }) bedConfiguration: Bed[];
  @Column('text', { array: true, default: '{}' }) amenities: string[];
  @Column({ name: 'size_sqm', type: 'int', nullable: true }) sizeSqm?: number | null;
  @Column({ name: 'sort_order', type: 'int', default: 0 }) sortOrder: number;
}
