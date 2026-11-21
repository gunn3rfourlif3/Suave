import { Type } from 'class-transformer';
import {
  ArrayUnique, IsArray, IsBoolean, IsEmail, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min,
} from 'class-validator';
import { PURPOSES, Purpose } from '../payments/payment.rules';
import { INITIAL_STATUSES, InitialStatus, ReservationStatus, STATUSES } from './reservation-status';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_MSG = { message: 'dates are written YYYY-MM-DD' };
export const SOURCES = ['direct', 'phone', 'email', 'walk_in', 'website', 'airbnb', 'booking_com', 'other'] as const;
export type Source = (typeof SOURCES)[number];

export class CreateReservationDto {
  @IsUUID() roomId: string;
  /** The guest's profile. Without one the booking is linked by email, or a new profile is made. */
  @IsOptional() @IsUUID() guestId?: string;
  @IsOptional() @IsUUID() ratePlanId?: string;
  @Matches(DATE, DATE_MSG) checkIn: string;
  @Matches(DATE, DATE_MSG) checkOut: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(30) adults: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(30) children?: number;
  @IsString() @IsNotEmpty() @MaxLength(120) guestName: string;
  @IsOptional() @IsEmail() guestEmail?: string | null;
  @IsOptional() @IsString() @MaxLength(32) guestPhone?: string | null;
  @IsOptional() @IsString() @MaxLength(4000) notes?: string | null;
  @IsOptional() @IsIn(SOURCES) source?: Source;
  @IsOptional() @IsIn(INITIAL_STATUSES) status?: InitialStatus;
  /** How long a provisional booking holds the room before it lapses. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(336) holdHours?: number;
  /** A negotiated price. Owners and managers only. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(10_000_000_000) totalCents?: number;
  /** Sell despite rate restrictions (minimum stay, closed to arrival…). Owners and managers only. */
  @IsOptional() @IsBoolean() override?: boolean;
  /**
   * Card payments to ask the guest for as the booking is made (a deposit, a
   * card guarantee, a damage hold), each at the property's default amount.
   * Not for enquiries.
   */
  @IsOptional() @IsArray() @ArrayUnique() @IsIn(PURPOSES, { each: true }) payments?: Purpose[];
}

/** Guest details and notes: nothing that changes the room, the nights or the price. */
export class UpdateReservationDto {
  /** Re-link the booking to another profile (it was filed under the wrong guest). */
  @IsOptional() @IsUUID() guestId?: string;
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(120) guestName?: string;
  @IsOptional() @IsEmail() guestEmail?: string | null;
  @IsOptional() @IsString() @MaxLength(32) guestPhone?: string | null;
  @IsOptional() @IsString() @MaxLength(4000) notes?: string | null;
  @IsOptional() @IsIn(SOURCES) source?: Source;
}

/** Move to another room or other nights, or change the party. Re-priced unless a price is given. */
export class ChangeStayDto {
  @IsOptional() @IsUUID() roomId?: string;
  @IsOptional() @Matches(DATE, DATE_MSG) checkIn?: string;
  @IsOptional() @Matches(DATE, DATE_MSG) checkOut?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(30) adults?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(30) children?: number;
  /** Keep the price as sold instead of re-quoting (a room move for the house's convenience). */
  @IsOptional() @IsBoolean() keepPrice?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(10_000_000_000) totalCents?: number;
  @IsOptional() @IsBoolean() override?: boolean;
}

export class StatusDto {
  @IsIn(STATUSES) to: ReservationStatus;
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(336) holdHours?: number;
  /** On cancelling: release card holds (default). False keeps a guarantee to charge a cancellation fee. */
  @IsOptional() @IsBoolean() releaseHolds?: boolean;
}

export class ListReservationsDto {
  @IsUUID() propertyId: string;
  @Matches(DATE, DATE_MSG) from: string;
  @Matches(DATE, DATE_MSG) to: string;
  @IsOptional() @IsIn(['true', 'false']) includeCancelled?: 'true' | 'false';
}

export class AvailabilityDto {
  @IsUUID() propertyId: string;
  @Matches(DATE, DATE_MSG) checkIn: string;
  @Matches(DATE, DATE_MSG) checkOut: string;
}
