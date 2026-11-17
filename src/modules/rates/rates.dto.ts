import { Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, Max,
  MaxLength, Min, ValidateNested,
} from 'class-validator';
import { MAX_NIGHTS, MEAL_PLANS, MealPlan } from './quote.engine';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_MSG = { message: 'dates are written YYYY-MM-DD' };
// R10m a night is past any boutique property; the cap keeps cents inside a JS safe integer after a 90-night sum.
const MAX_CENTS = 1_000_000_000;

export class TierDto {
  @Type(() => Number) @IsInt() @Min(0) @Max(365) daysBefore: number;
  @Type(() => Number) @IsInt() @Min(0) @Max(100) chargePercent: number;
}

export class CreatePolicyDto {
  @IsUUID() propertyId: string;
  @IsString() @IsNotEmpty() @MaxLength(80) name: string;
  @IsOptional() @IsString() @MaxLength(2000) description?: string | null;
  @IsOptional() @IsBoolean() nonRefundable?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(8) @ValidateNested({ each: true }) @Type(() => TierDto) tiers?: TierDto[];
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100) noShowChargePercent?: number;
}

export class UpdatePolicyDto {
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(80) name?: string;
  @IsOptional() @IsString() @MaxLength(2000) description?: string | null;
  @IsOptional() @IsBoolean() nonRefundable?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(8) @ValidateNested({ each: true }) @Type(() => TierDto) tiers?: TierDto[];
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100) noShowChargePercent?: number;
}

export class CreateRatePlanDto {
  @IsUUID() propertyId: string;
  @IsString() @IsNotEmpty() @MaxLength(80) name: string;
  @IsOptional() @IsString() @Matches(/^[A-Za-z0-9]{0,8}$/, { message: 'code is up to 8 letters or digits' }) code?: string | null;
  @IsOptional() @IsString() @MaxLength(2000) description?: string | null;
  @IsOptional() @IsIn(MEAL_PLANS) mealPlan?: MealPlan;
  @IsOptional() @IsUUID() cancellationPolicyId?: string | null;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(MAX_NIGHTS) minStay?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(365) maxStay?: number | null;
  @IsOptional() @IsBoolean() active?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() sortOrder?: number;
}

/** propertyId is absent on purpose: a plan's prices belong to its property's room types. */
export class UpdateRatePlanDto {
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(80) name?: string;
  @IsOptional() @IsString() @Matches(/^[A-Za-z0-9]{0,8}$/, { message: 'code is up to 8 letters or digits' }) code?: string | null;
  @IsOptional() @IsString() @MaxLength(2000) description?: string | null;
  @IsOptional() @IsIn(MEAL_PLANS) mealPlan?: MealPlan;
  @IsOptional() @IsUUID() cancellationPolicyId?: string | null;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(MAX_NIGHTS) minStay?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(365) maxStay?: number | null;
  @IsOptional() @IsBoolean() active?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() sortOrder?: number;
}

export class CreateSeasonDto {
  @IsUUID() propertyId: string;
  @IsString() @IsNotEmpty() @MaxLength(80) name: string;
  @Matches(DATE, DATE_MSG) startDate: string;
  @Matches(DATE, DATE_MSG) endDate: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100) priority?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(MAX_NIGHTS) minStay?: number | null;
  @IsOptional() @IsBoolean() closedToArrival?: boolean;
  @IsOptional() @IsBoolean() closedToDeparture?: boolean;
  @IsOptional() @IsBoolean() stopSell?: boolean;
}

export class UpdateSeasonDto {
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(80) name?: string;
  @IsOptional() @Matches(DATE, DATE_MSG) startDate?: string;
  @IsOptional() @Matches(DATE, DATE_MSG) endDate?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100) priority?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(MAX_NIGHTS) minStay?: number | null;
  @IsOptional() @IsBoolean() closedToArrival?: boolean;
  @IsOptional() @IsBoolean() closedToDeparture?: boolean;
  @IsOptional() @IsBoolean() stopSell?: boolean;
}

/** One cell of the price grid: plan x room type x (season or base). Saving it again replaces it. */
export class PutPriceDto {
  @IsUUID() ratePlanId: string;
  @IsUUID() roomTypeId: string;
  @IsOptional() @IsUUID() seasonId?: string | null;
  @Type(() => Number) @IsInt() @Min(1) @Max(MAX_CENTS) nightlyCents: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(30) baseOccupancy?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(MAX_CENTS) extraAdultCents?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(MAX_CENTS) extraChildCents?: number;
}

export class QuoteDto {
  @IsUUID() roomTypeId: string;
  /** Omit to quote every plan on sale for the room type. */
  @IsOptional() @IsUUID() ratePlanId?: string;
  @Matches(DATE, DATE_MSG) checkIn: string;
  @Matches(DATE, DATE_MSG) checkOut: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(30) adults: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(30) children?: number;
}
