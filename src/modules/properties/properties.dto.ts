import { Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsEmail, IsIn, IsInt, IsNotEmpty, IsObject, IsOptional, IsString,
  IsUUID, Matches, Max, MaxLength, Min, ValidateNested,
} from 'class-validator';
import { PROPERTY_TYPES, PropertyType } from './property.entity';
import { BED_TYPES, BedType, MAX_AMENITIES, MAX_OCCUPANCY } from './room-type.rules';

// 24-hour clock, minutes optional seconds: what <input type="time"> sends.
const TIME = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;

export class AddressDto {
  @IsOptional() @IsString() @MaxLength(120) line1?: string;
  @IsOptional() @IsString() @MaxLength(120) line2?: string;
  @IsOptional() @IsString() @MaxLength(80) suburb?: string;
  @IsOptional() @IsString() @MaxLength(80) city?: string;
  @IsOptional() @IsString() @MaxLength(80) province?: string;
  @IsOptional() @IsString() @MaxLength(12) postalCode?: string;
  @IsOptional() @IsString() @MaxLength(56) country?: string;
}

export class CreatePropertyDto {
  @IsString() @IsNotEmpty() @MaxLength(120) name: string;
  @IsOptional() @IsIn(PROPERTY_TYPES) type?: PropertyType;
  @IsOptional() @IsString() @MaxLength(4000) description?: string | null;
  @IsOptional() @IsObject() @ValidateNested() @Type(() => AddressDto) address?: AddressDto;
  @IsOptional() @IsEmail() email?: string | null;
  @IsOptional() @IsString() @MaxLength(32) phone?: string | null;
  @IsOptional() @IsString() @MaxLength(64) timezone?: string;
  @IsOptional() @Matches(TIME, { message: 'checkInTime must be HH:MM' }) checkInTime?: string;
  @IsOptional() @Matches(TIME, { message: 'checkOutTime must be HH:MM' }) checkOutTime?: string;
}

export class UpdatePropertyDto {
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(120) name?: string;
  @IsOptional() @IsIn(PROPERTY_TYPES) type?: PropertyType;
  @IsOptional() @IsString() @MaxLength(4000) description?: string | null;
  @IsOptional() @IsObject() @ValidateNested() @Type(() => AddressDto) address?: AddressDto;
  @IsOptional() @IsEmail() email?: string | null;
  @IsOptional() @IsString() @MaxLength(32) phone?: string | null;
  @IsOptional() @IsString() @MaxLength(64) timezone?: string;
  @IsOptional() @Matches(TIME, { message: 'checkInTime must be HH:MM' }) checkInTime?: string;
  @IsOptional() @Matches(TIME, { message: 'checkOutTime must be HH:MM' }) checkOutTime?: string;
  @IsOptional() @IsIn(['active', 'archived']) status?: 'active' | 'archived';
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(1000) tourismLevyBps?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(10_000) depositBps?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(10_000_000) damageHoldCents?: number;
  @IsOptional() @IsString() @MaxLength(160) legalName?: string | null;
  /** Spaces are allowed as typed; the service checks the digits. */
  @IsOptional() @IsString() @MaxLength(20) vatNumber?: string | null;
  @IsOptional() @IsString() @MaxLength(40) registrationNumber?: string | null;
  @IsOptional() @IsString() @MaxLength(8) invoicePrefix?: string | null;
}

export class BedDto {
  @IsIn(BED_TYPES) type: BedType;
  @Type(() => Number) @IsInt() @Min(1) @Max(20) count: number;
}

export class CreateRoomTypeDto {
  @IsUUID() propertyId: string;
  @IsString() @IsNotEmpty() @MaxLength(80) name: string;
  @IsOptional() @IsString() @Matches(/^[A-Za-z0-9]{1,6}$/, { message: 'code is 1 to 6 letters or digits' }) code?: string | null;
  @IsOptional() @IsString() @MaxLength(4000) description?: string | null;
  @Type(() => Number) @IsInt() @Min(1) @Max(MAX_OCCUPANCY) maxOccupancy: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(MAX_OCCUPANCY) maxAdults?: number | null;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(MAX_OCCUPANCY) maxChildren?: number | null;
  @IsArray() @ArrayMaxSize(BED_TYPES.length * 4) @ValidateNested({ each: true }) @Type(() => BedDto) bedConfiguration: BedDto[];
  @IsOptional() @IsArray() @ArrayMaxSize(MAX_AMENITIES * 2) @IsString({ each: true }) amenities?: string[];
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100000) sizeSqm?: number | null;
  @IsOptional() @Type(() => Number) @IsInt() sortOrder?: number;
}

/** propertyId is absent on purpose: moving a type between properties would strand its rooms. */
export class UpdateRoomTypeDto {
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(80) name?: string;
  @IsOptional() @IsString() @Matches(/^[A-Za-z0-9]{0,6}$/, { message: 'code is up to 6 letters or digits' }) code?: string | null;
  @IsOptional() @IsString() @MaxLength(4000) description?: string | null;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(MAX_OCCUPANCY) maxOccupancy?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(MAX_OCCUPANCY) maxAdults?: number | null;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(MAX_OCCUPANCY) maxChildren?: number | null;
  @IsOptional() @IsArray() @ArrayMaxSize(BED_TYPES.length * 4) @ValidateNested({ each: true }) @Type(() => BedDto) bedConfiguration?: BedDto[];
  @IsOptional() @IsArray() @ArrayMaxSize(MAX_AMENITIES * 2) @IsString({ each: true }) amenities?: string[];
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100000) sizeSqm?: number | null;
  @IsOptional() @Type(() => Number) @IsInt() sortOrder?: number;
}

export class CreateRoomDto {
  @IsUUID() roomTypeId: string;
  @IsString() @IsNotEmpty() @MaxLength(60) name: string;
  @IsOptional() @IsString() @MaxLength(20) floor?: string | null;
  @IsOptional() @IsString() @MaxLength(2000) notes?: string | null;
  @IsOptional() @IsBoolean() active?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() sortOrder?: number;
}

/** A room may change type within its property (a refit), never property. */
export class UpdateRoomDto {
  @IsOptional() @IsUUID() roomTypeId?: string;
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(60) name?: string;
  @IsOptional() @IsString() @MaxLength(20) floor?: string | null;
  @IsOptional() @IsString() @MaxLength(2000) notes?: string | null;
  @IsOptional() @IsBoolean() active?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() sortOrder?: number;
}
