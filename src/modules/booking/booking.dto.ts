import { Type } from 'class-transformer';
import {
  Equals, IsBoolean, IsEmail, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min,
} from 'class-validator';
import { SITE_PAYMENTS, SitePayment } from './booking.rules';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_MSG = { message: 'dates are written YYYY-MM-DD' };
/** A brand key as the web derives it from the host: a vendor slug or a domain. */
const KEY = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/;
const KEY_MSG = { message: 'site is a property slug or domain' };

export class SiteQueryDto {
  @Matches(KEY, KEY_MSG) site: string;
  @IsOptional() @IsString() @MaxLength(60) property?: string;
}

export class SearchDto extends SiteQueryDto {
  @Matches(DATE, DATE_MSG) checkIn: string;
  @Matches(DATE, DATE_MSG) checkOut: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(12) adults: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(12) children?: number;
}

export class BookDto extends SearchDto {
  /** One per attempt, made by the guest's browser, so pressing Book twice makes one booking. */
  @IsUUID() requestKey: string;
  @IsUUID() roomTypeId: string;
  @IsUUID() ratePlanId: string;
  /** What the guest was shown. A price that has moved since is not sold silently. */
  @Type(() => Number) @IsInt() @Min(0) expectedTotalCents: number;
  @IsString() @IsNotEmpty() @MaxLength(120) guestName: string;
  @IsEmail() @MaxLength(200) guestEmail: string;
  @IsString() @IsNotEmpty() @MaxLength(32) guestPhone: string;
  @IsOptional() @IsString() @MaxLength(2000) notes?: string;
  @IsBoolean() @Equals(true, { message: 'Please accept the booking terms.' }) acceptTerms: boolean;
  @IsOptional() @IsBoolean() marketingConsent?: boolean;
}

export class SiteSettingsDto {
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsString() @MaxLength(60) slug?: string;
  /** The property's own domain for the site; empty or null removes it. */
  @IsOptional() @IsString() @MaxLength(253) domain?: string | null;
  @IsOptional() @IsString() @MaxLength(160) headline?: string | null;
  @IsOptional() @IsString() @MaxLength(2000) intro?: string | null;
  @IsOptional() @IsString() @MaxLength(7) brandColor?: string | null;
  @IsOptional() @IsString() @MaxLength(8000) terms?: string | null;
  @IsOptional() @IsIn(SITE_PAYMENTS) payment?: SitePayment;
  @IsOptional() @Type(() => Number) @IsInt() @Min(10) @Max(120) holdMinutes?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(30) minLeadDays?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(30) @Max(730) maxAdvanceDays?: number;
}
