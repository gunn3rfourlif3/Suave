import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { Purpose, PURPOSES } from './payment.rules';

// As folio.dto: far beyond any stay.
const MAX_CENTS = 10_000_000_000;

export class RequestPaymentDto {
  @IsIn(PURPOSES) purpose: Purpose;
  /** Omitted: the property's deposit share, the balance, the stay or the damage hold, by purpose. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(MAX_CENTS) amountCents?: number;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}

export class CaptureDto {
  /** Omitted: everything held. Less releases the rest. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(MAX_CENTS) amountCents?: number;
  @IsString() @IsNotEmpty() @MaxLength(300) reason: string;
}

export class CardRefundDto {
  @Type(() => Number) @IsInt() @Min(1) @Max(MAX_CENTS) amountCents: number;
  @IsString() @IsNotEmpty() @MaxLength(300) reason: string;
}

export class DevDecisionDto {
  @IsBoolean() approve: boolean;
}
