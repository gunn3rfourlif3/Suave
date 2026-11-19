import { Type } from 'class-transformer';
import { IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { PAYMENT_METHODS, PaymentMethod } from './folio.engine';

// R100 million: far beyond any stay, low enough that no sum of postings nears a double's exact integers.
const MAX_CENTS = 10_000_000_000;

export class ChargeDto {
  /** An extra (wine, transfer, spa) or more accommodation (late check-out, a corrected night). */
  @IsIn(['extra', 'room_charge']) kind: 'extra' | 'room_charge';
  @IsString() @IsNotEmpty() @MaxLength(200) description: string;
  /** Each, VAT included. */
  @Type(() => Number) @IsInt() @Min(1) @Max(MAX_CENTS) amountCents: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(999) quantity?: number;
}

export class PaymentDto {
  @Type(() => Number) @IsInt() @Min(1) @Max(MAX_CENTS) amountCents: number;
  @IsIn(PAYMENT_METHODS) method: PaymentMethod;
  /** The bank reference, card slip or channel payout id. */
  @IsOptional() @IsString() @MaxLength(120) reference?: string;
}

export class RefundDto {
  @Type(() => Number) @IsInt() @Min(1) @Max(MAX_CENTS) amountCents: number;
  @IsIn(PAYMENT_METHODS) method: PaymentMethod;
  @IsString() @IsNotEmpty() @MaxLength(300) reason: string;
  @IsOptional() @IsString() @MaxLength(120) reference?: string;
}

export class DepositDto {
  @IsIn(['hold', 'return', 'forfeit']) action: 'hold' | 'return' | 'forfeit';
  @Type(() => Number) @IsInt() @Min(1) @Max(MAX_CENTS) amountCents: number;
  @IsOptional() @IsIn(PAYMENT_METHODS) method?: PaymentMethod;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}

export class CommissionDto {
  @Type(() => Number) @IsInt() @Min(1) @Max(MAX_CENTS) amountCents: number;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
  @IsOptional() @IsString() @MaxLength(120) reference?: string;
}

export class ReverseDto {
  @IsString() @IsNotEmpty() @MaxLength(300) reason: string;
}
