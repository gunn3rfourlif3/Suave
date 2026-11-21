import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { INVOICE_PREFIX, isVatNumber } from '../billing/invoice.rules';
import { TenantContextService } from '@common/tenancy/tenant-context.service';
import { isE164, toE164 } from '@common/phone/e164';
import { Property } from './property.entity';
import { RoomType } from './room-type.entity';
import { Room } from './room.entity';
import {
  CreatePropertyDto, CreateRoomDto, CreateRoomTypeDto, UpdatePropertyDto, UpdateRoomDto, UpdateRoomTypeDto,
} from './properties.dto';
import { normaliseAmenities, normaliseBeds, occupancyProblems } from './room-type.rules';

/** Postgres returns time columns as 'HH:MM:SS'; screens and emails want 'HH:MM'. */
const hhmm = (t: string | null | undefined) => (t ? t.slice(0, 5) : t);

const blankToNull = (s: string | null | undefined) => {
  if (s === undefined) return undefined;
  const t = (s ?? '').trim();
  return t ? t : null;
};

/**
 * Properties, room types and rooms.
 *
 * Every query runs on the RLS-scoped manager, so another vendor's ids simply
 * do not exist here: a lookup by a foreign uuid is a 404, never a 403 that
 * would confirm the row is real. vendorId is still stamped on writes so the
 * policy's WITH CHECK has something to agree with.
 */
@Injectable()
export class PropertiesService {
  constructor(private readonly tenant: TenantContextService) {}

  // ---- Properties ----

  async listProperties() {
    const rows: any[] = await this.tenant.getManager().query(`
      SELECT p.id, p.name, p.type, p.status, p.address, p.timezone,
             p.check_in_time AS "checkInTime", p.check_out_time AS "checkOutTime",
             (SELECT count(*)::int FROM room_types t WHERE t.property_id = p.id AND t.deleted_at IS NULL) AS "roomTypeCount",
             (SELECT count(*)::int FROM rooms r WHERE r.property_id = p.id AND r.deleted_at IS NULL) AS "roomCount",
             (SELECT count(*)::int FROM rooms r WHERE r.property_id = p.id AND r.deleted_at IS NULL AND r.active) AS "activeRoomCount"
        FROM properties p
       WHERE p.deleted_at IS NULL
       ORDER BY p.status, p.name;`);
    return rows.map((r) => ({ ...r, checkInTime: hhmm(r.checkInTime), checkOutTime: hhmm(r.checkOutTime) }));
  }

  /** The property with its room types and rooms: everything the property screen needs in one call. */
  async getProperty(id: string) {
    const property = await this.findProperty(id);
    // One after the other: both run on the request's single transaction
    // connection, and pg refuses overlapping queries on one client (pg@9).
    const roomTypes = await this.listRoomTypes(id);
    const rooms = await this.listRooms(id);
    return { ...this.presentProperty(property), roomTypes, rooms };
  }

  async createProperty(dto: CreatePropertyDto) {
    const repo = this.tenant.getRepository(Property);
    await this.assertPropertyNameFree(dto.name);
    const saved = await repo.save(
      repo.create({
        vendorId: this.requireVendor(),
        name: dto.name.trim(),
        type: dto.type ?? 'boutique_hotel',
        description: blankToNull(dto.description) ?? null,
        address: { ...(dto.address ?? {}) },
        email: blankToNull(dto.email)?.toLowerCase() ?? null,
        phone: this.phone(dto.phone) ?? null,
        timezone: dto.timezone ?? 'Africa/Johannesburg',
        checkInTime: dto.checkInTime ?? '14:00',
        checkOutTime: dto.checkOutTime ?? '10:00',
      }),
    );
    return this.presentProperty(await this.findProperty(saved.id));
  }

  async updateProperty(id: string, dto: UpdatePropertyDto) {
    const repo = this.tenant.getRepository(Property);
    const p = await this.findProperty(id);
    if (dto.name !== undefined && dto.name.trim().toLowerCase() !== p.name.trim().toLowerCase()) {
      await this.assertPropertyNameFree(dto.name, id);
    }
    if (dto.name !== undefined) p.name = dto.name.trim();
    if (dto.type !== undefined) p.type = dto.type;
    if (dto.description !== undefined) p.description = blankToNull(dto.description) ?? null;
    if (dto.address !== undefined) p.address = { ...dto.address };
    if (dto.email !== undefined) p.email = blankToNull(dto.email)?.toLowerCase() ?? null;
    if (dto.phone !== undefined) p.phone = this.phone(dto.phone) ?? null;
    if (dto.timezone !== undefined) p.timezone = dto.timezone;
    if (dto.checkInTime !== undefined) p.checkInTime = dto.checkInTime;
    if (dto.checkOutTime !== undefined) p.checkOutTime = dto.checkOutTime;
    if (dto.status !== undefined) p.status = dto.status;
    if (dto.tourismLevyBps !== undefined) p.tourismLevyBps = dto.tourismLevyBps;
    if (dto.depositBps !== undefined) p.depositBps = dto.depositBps;
    if (dto.damageHoldCents !== undefined) p.damageHoldCents = dto.damageHoldCents;
    if (dto.legalName !== undefined) p.legalName = blankToNull(dto.legalName) ?? null;
    if (dto.registrationNumber !== undefined) p.registrationNumber = blankToNull(dto.registrationNumber) ?? null;
    if (dto.vatNumber !== undefined) {
      const vat = blankToNull(dto.vatNumber)?.replace(/\s+/g, '') ?? null;
      if (vat && !isVatNumber(vat)) throw new BadRequestException('A South African VAT number is 10 digits and starts with 4.');
      p.vatNumber = vat;
    }
    if (dto.invoicePrefix !== undefined) {
      const prefix = blankToNull(dto.invoicePrefix)?.toUpperCase() ?? null;
      if (prefix && !INVOICE_PREFIX.test(prefix)) throw new BadRequestException('An invoice prefix is up to 8 letters or digits.');
      p.invoicePrefix = prefix;
    }
    await repo.save(p);
    return this.presentProperty(await this.findProperty(id));
  }

  /**
   * Refused while the property still has room types: deleting the building
   * out from under its rooms would orphan them on every screen. Archive is the
   * everyday way to take a property out of use.
   */
  async removeProperty(id: string) {
    await this.findProperty(id);
    const types = await this.tenant.getRepository(RoomType).count({ where: { propertyId: id } });
    if (types > 0) {
      throw new BadRequestException('Remove this property’s room types first, or archive it instead.');
    }
    await this.tenant.getRepository(Property).softDelete(id);
    return { id, deleted: true as const };
  }

  // ---- Room types ----

  async listRoomTypes(propertyId?: string) {
    const rows: any[] = await this.tenant.getManager().query(
      `SELECT t.id, t.property_id AS "propertyId", t.name, t.code, t.description,
              t.max_occupancy AS "maxOccupancy", t.max_adults AS "maxAdults", t.max_children AS "maxChildren",
              t.bed_configuration AS "bedConfiguration", t.amenities, t.size_sqm AS "sizeSqm",
              t.sort_order AS "sortOrder",
              (SELECT count(*)::int FROM rooms r WHERE r.room_type_id = t.id AND r.deleted_at IS NULL) AS "roomCount"
         FROM room_types t
        WHERE t.deleted_at IS NULL AND ($1::uuid IS NULL OR t.property_id = $1::uuid)
        ORDER BY t.sort_order, t.name;`,
      [propertyId ?? null],
    );
    return rows;
  }

  async createRoomType(dto: CreateRoomTypeDto) {
    await this.findProperty(dto.propertyId);
    const beds = normaliseBeds(dto.bedConfiguration);
    this.assertOccupancy({ maxOccupancy: dto.maxOccupancy, maxAdults: dto.maxAdults, maxChildren: dto.maxChildren, beds });
    await this.assertRoomTypeFree(dto.propertyId, dto.name, blankToNull(dto.code) ?? null);
    const repo = this.tenant.getRepository(RoomType);
    const saved = await repo.save(
      repo.create({
        vendorId: this.requireVendor(),
        propertyId: dto.propertyId,
        name: dto.name.trim(),
        code: blankToNull(dto.code)?.toUpperCase() ?? null,
        description: blankToNull(dto.description) ?? null,
        maxOccupancy: dto.maxOccupancy,
        maxAdults: dto.maxAdults ?? null,
        maxChildren: dto.maxChildren ?? null,
        bedConfiguration: beds,
        amenities: normaliseAmenities(dto.amenities),
        sizeSqm: dto.sizeSqm ?? null,
        sortOrder: dto.sortOrder ?? 0,
      }),
    );
    return this.findRoomTypeRow(saved.id);
  }

  async updateRoomType(id: string, dto: UpdateRoomTypeDto) {
    const repo = this.tenant.getRepository(RoomType);
    const t = await this.findRoomType(id);
    const next = {
      maxOccupancy: dto.maxOccupancy ?? t.maxOccupancy,
      maxAdults: dto.maxAdults !== undefined ? dto.maxAdults : t.maxAdults,
      maxChildren: dto.maxChildren !== undefined ? dto.maxChildren : t.maxChildren,
      beds: normaliseBeds(dto.bedConfiguration ?? t.bedConfiguration),
    };
    this.assertOccupancy(next);
    const code = dto.code !== undefined ? blankToNull(dto.code) ?? null : t.code ?? null;
    await this.assertRoomTypeFree(t.propertyId, dto.name ?? t.name, code, id);

    if (dto.name !== undefined) t.name = dto.name.trim();
    t.code = code ? code.toUpperCase() : null;
    if (dto.description !== undefined) t.description = blankToNull(dto.description) ?? null;
    t.maxOccupancy = next.maxOccupancy;
    t.maxAdults = next.maxAdults ?? null;
    t.maxChildren = next.maxChildren ?? null;
    t.bedConfiguration = next.beds;
    if (dto.amenities !== undefined) t.amenities = normaliseAmenities(dto.amenities);
    if (dto.sizeSqm !== undefined) t.sizeSqm = dto.sizeSqm ?? null;
    if (dto.sortOrder !== undefined) t.sortOrder = dto.sortOrder;
    await repo.save(t);
    return this.findRoomTypeRow(id);
  }

  async removeRoomType(id: string) {
    await this.findRoomType(id);
    const rooms = await this.tenant.getRepository(Room).count({ where: { roomTypeId: id } });
    if (rooms > 0) throw new BadRequestException('Move or remove the rooms of this type first.');
    await this.tenant.getRepository(RoomType).softDelete(id);
    return { id, deleted: true as const };
  }

  // ---- Rooms ----

  listRooms(propertyId?: string): Promise<any[]> {
    return this.tenant.getManager().query(
      `SELECT r.id, r.property_id AS "propertyId", r.room_type_id AS "roomTypeId", r.name, r.floor, r.notes,
              r.active, r.sort_order AS "sortOrder", t.name AS "roomTypeName", t.code AS "roomTypeCode"
         FROM rooms r
         JOIN room_types t ON t.id = r.room_type_id
        WHERE r.deleted_at IS NULL AND ($1::uuid IS NULL OR r.property_id = $1::uuid)
        ORDER BY r.sort_order, r.name;`,
      [propertyId ?? null],
    );
  }

  async createRoom(dto: CreateRoomDto) {
    // The property comes from the room type, so a room cannot be filed under
    // one property with another property's type.
    const type = await this.findRoomType(dto.roomTypeId);
    await this.assertRoomNameFree(type.propertyId, dto.name);
    const repo = this.tenant.getRepository(Room);
    const saved = await repo.save(
      repo.create({
        vendorId: this.requireVendor(),
        propertyId: type.propertyId,
        roomTypeId: type.id,
        name: dto.name.trim(),
        floor: blankToNull(dto.floor) ?? null,
        notes: blankToNull(dto.notes) ?? null,
        active: dto.active ?? true,
        sortOrder: dto.sortOrder ?? 0,
      }),
    );
    return this.findRoomRow(saved.id);
  }

  async updateRoom(id: string, dto: UpdateRoomDto) {
    const repo = this.tenant.getRepository(Room);
    const r = await this.findRoom(id);
    if (dto.roomTypeId !== undefined && dto.roomTypeId !== r.roomTypeId) {
      const type = await this.findRoomType(dto.roomTypeId);
      if (type.propertyId !== r.propertyId) {
        throw new BadRequestException('A room can only change to a room type of its own property.');
      }
      r.roomTypeId = type.id;
    }
    if (dto.name !== undefined && dto.name.trim().toLowerCase() !== r.name.trim().toLowerCase()) {
      await this.assertRoomNameFree(r.propertyId, dto.name, id);
    }
    if (dto.name !== undefined) r.name = dto.name.trim();
    if (dto.floor !== undefined) r.floor = blankToNull(dto.floor) ?? null;
    if (dto.notes !== undefined) r.notes = blankToNull(dto.notes) ?? null;
    if (dto.active !== undefined) r.active = dto.active;
    if (dto.sortOrder !== undefined) r.sortOrder = dto.sortOrder;
    await repo.save(r);
    return this.findRoomRow(id);
  }

  /**
   * Soft delete, refused once the room has ever been booked: its reservations
   * (and, from Day 9, their folios) must keep pointing at a room that exists.
   * Taking it off sale is the everyday alternative.
   */
  async removeRoom(id: string) {
    await this.findRoom(id);
    const [booked] = await this.tenant.getManager().query(`SELECT 1 FROM reservations WHERE room_id = $1 LIMIT 1`, [id]);
    if (booked) throw new BadRequestException('This room has reservations. Take it off sale instead.');
    await this.tenant.getRepository(Room).softDelete(id);
    return { id, deleted: true as const };
  }

  // ---- helpers ----

  private requireVendor(): string {
    const v = this.tenant.vendorId;
    // A platform admin outside impersonation has no vendor; RLS would refuse
    // the insert anyway, but with a message nobody could act on.
    if (!v) throw new BadRequestException('Sign in to a property to manage its rooms.');
    return v;
  }

  private phone(raw: string | null | undefined): string | null | undefined {
    if (raw === undefined) return undefined;
    if (raw === null || !raw.trim()) return null;
    const e = toE164(raw);
    if (!e || !isE164(e)) throw new BadRequestException('That phone number does not look right.');
    return e;
  }

  private presentProperty(p: Property) {
    return {
      id: p.id,
      name: p.name,
      type: p.type,
      description: p.description ?? null,
      address: p.address ?? {},
      email: p.email ?? null,
      phone: p.phone ?? null,
      timezone: p.timezone,
      checkInTime: hhmm(p.checkInTime),
      checkOutTime: hhmm(p.checkOutTime),
      tourismLevyBps: p.tourismLevyBps ?? 0,
      depositBps: p.depositBps ?? 0,
      damageHoldCents: Number(p.damageHoldCents ?? 0),
      legalName: p.legalName ?? null,
      vatNumber: p.vatNumber ?? null,
      registrationNumber: p.registrationNumber ?? null,
      invoicePrefix: p.invoicePrefix ?? null,
      status: p.status,
    };
  }

  private async findProperty(id: string): Promise<Property> {
    const p = await this.tenant.getRepository(Property).findOne({ where: { id } });
    if (!p) throw new NotFoundException('Property not found');
    return p;
  }

  private async findRoomType(id: string): Promise<RoomType> {
    const t = await this.tenant.getRepository(RoomType).findOne({ where: { id } });
    if (!t) throw new NotFoundException('Room type not found');
    return t;
  }

  private async findRoom(id: string): Promise<Room> {
    const r = await this.tenant.getRepository(Room).findOne({ where: { id } });
    if (!r) throw new NotFoundException('Room not found');
    return r;
  }

  private async findRoomTypeRow(id: string) {
    const [row] = (await this.listRoomTypes()).filter((t: any) => t.id === id);
    return row;
  }

  private async findRoomRow(id: string) {
    const [row] = (await this.listRooms()).filter((r: any) => r.id === id);
    return row;
  }

  private assertOccupancy(i: Parameters<typeof occupancyProblems>[0]) {
    const problems = occupancyProblems(i);
    if (problems.length) throw new BadRequestException(problems);
  }

  // The unique indexes are the real guarantee; these checks exist so the
  // person sees a sentence instead of a constraint name. Checking first also
  // keeps the request transaction usable, which a caught 23505 would not.
  private async assertPropertyNameFree(name: string, exceptId?: string) {
    const [hit] = await this.tenant.getManager().query(
      `SELECT 1 FROM properties WHERE deleted_at IS NULL AND lower(btrim(name)) = lower(btrim($1))
          AND ($2::uuid IS NULL OR id <> $2::uuid) LIMIT 1`,
      [name, exceptId ?? null],
    );
    if (hit) throw new ConflictException(`You already have a property called “${name.trim()}”.`);
  }

  private async assertRoomTypeFree(propertyId: string, name: string, code: string | null, exceptId?: string) {
    const [hit] = await this.tenant.getManager().query(
      `SELECT (lower(btrim(name)) = lower(btrim($2))) AS "sameName"
         FROM room_types
        WHERE deleted_at IS NULL AND property_id = $1
          AND ($4::uuid IS NULL OR id <> $4::uuid)
          AND (lower(btrim(name)) = lower(btrim($2)) OR ($3::text IS NOT NULL AND upper(code) = upper($3::text)))
        LIMIT 1`,
      [propertyId, name, code, exceptId ?? null],
    );
    if (!hit) return;
    throw new ConflictException(
      hit.sameName
        ? `This property already has a room type called “${name.trim()}”.`
        : `The code “${(code ?? '').toUpperCase()}” is already used by another room type here.`,
    );
  }

  private async assertRoomNameFree(propertyId: string, name: string, exceptId?: string) {
    const [hit] = await this.tenant.getManager().query(
      `SELECT 1 FROM rooms WHERE deleted_at IS NULL AND property_id = $1 AND lower(btrim(name)) = lower(btrim($2))
          AND ($3::uuid IS NULL OR id <> $3::uuid) LIMIT 1`,
      [propertyId, name, exceptId ?? null],
    );
    if (hit) throw new ConflictException(`This property already has a room called “${name.trim()}”.`);
  }
}
