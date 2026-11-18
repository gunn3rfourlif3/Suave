import { Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsEmail, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Matches, Max, MaxLength,
  Min, ValidateNested,
} from 'class-validator';
import { CONSENT_METHODS, ConsentMethod, ID_KINDS, IdKind, OCCASION_KINDS, OccasionKind } from './guest.rules';

export class ListGuestsDto {
  /** Name, email or phone, any part. */
  @IsOptional() @IsString() @MaxLength(120) q?: string;
  @IsOptional() @IsIn(['true', 'false']) vip?: 'true' | 'false';
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
}

export class CreateGuestDto {
  @IsString() @IsNotEmpty() @MaxLength(120) name: string;
  @IsOptional() @IsString() @MaxLength(60) preferredName?: string | null;
  @IsOptional() @IsEmail() email?: string | null;
  @IsOptional() @IsString() @MaxLength(32) phone?: string | null;
  @IsOptional() @Matches(/^[A-Za-z]{2}$/, { message: 'country is a two-letter code, e.g. ZA' }) country?: string | null;
  @IsOptional() @IsString() @MaxLength(8) language?: string | null;
  @IsOptional() @IsString() @MaxLength(120) company?: string | null;
  @IsOptional() @IsBoolean() vip?: boolean;
  @IsOptional() @IsString() @MaxLength(500) vipNote?: string | null;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @MaxLength(40, { each: true }) tags?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(40) @IsString({ each: true }) @MaxLength(200, { each: true }) preferences?: string[];
  @IsOptional() @IsString() @MaxLength(4000) notes?: string | null;
}

export class UpdateGuestDto {
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(120) name?: string;
  @IsOptional() @IsString() @MaxLength(60) preferredName?: string | null;
  @IsOptional() @IsEmail() email?: string | null;
  @IsOptional() @IsString() @MaxLength(32) phone?: string | null;
  @IsOptional() @Matches(/^[A-Za-z]{2}$/, { message: 'country is a two-letter code, e.g. ZA' }) country?: string | null;
  @IsOptional() @IsString() @MaxLength(8) language?: string | null;
  @IsOptional() @IsString() @MaxLength(120) company?: string | null;
  @IsOptional() @IsBoolean() vip?: boolean;
  @IsOptional() @IsString() @MaxLength(500) vipNote?: string | null;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @MaxLength(40, { each: true }) tags?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(40) @IsString({ each: true }) @MaxLength(200, { each: true }) preferences?: string[];
  @IsOptional() @IsString() @MaxLength(4000) notes?: string | null;
}

export class IdentityDto {
  @IsIn(ID_KINDS) kind: IdKind;
  @IsString() @IsNotEmpty() @MaxLength(32) number: string;
  /** Issuing country, two letters. */
  @IsOptional() @Matches(/^[A-Za-z]{2}$/) country?: string | null;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) expires?: string | null;
}

export class ConsentDto {
  @IsIn(CONSENT_METHODS) method: ConsentMethod;
  /** What the guest agreed to, in the words used. */
  @IsString() @IsNotEmpty() @MaxLength(2000) wording: string;
}

export class SpecialDto {
  @IsOptional() @IsString() @MaxLength(2000) allergies?: string | null;
  @IsOptional() @IsString() @MaxLength(2000) dietary?: string | null;
  @IsOptional() @IsString() @MaxLength(2000) health?: string | null;
  @IsOptional() @IsString() @MaxLength(2000) accessibility?: string | null;
  /** Required unless a consent is already on file. */
  @IsOptional() @ValidateNested() @Type(() => ConsentDto) consent?: ConsentDto;
}

export class WithdrawDto {
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class MarketingDto {
  @IsBoolean() consent: boolean;
  @IsOptional() @IsIn(CONSENT_METHODS) method?: ConsentMethod;
  @IsOptional() @IsString() @MaxLength(2000) wording?: string;
}

export class OccasionDto {
  @IsIn(OCCASION_KINDS) kind: OccasionKind;
  @Type(() => Number) @IsInt() @Min(1) @Max(12) month: number;
  @Type(() => Number) @IsInt() @Min(1) @Max(31) day: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1900) @Max(2100) year?: number | null;
  @IsOptional() @IsString() @MaxLength(300) note?: string | null;
}
