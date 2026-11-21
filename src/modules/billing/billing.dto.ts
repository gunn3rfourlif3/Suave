import { Type } from 'class-transformer';
import { IsBoolean, IsEmail, IsIn, IsInt, IsNotEmpty, IsObject, IsOptional, IsString, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { PAYMENT_METHODS, PaymentMethod } from '../ledger/folio.engine';
import { PaymentDto } from '../ledger/folio.dto';

const MAX_CENTS = 10_000_000_000;

/** Who the invoice is made out to when it is not the guest: a company paying for a stay. */
export class InvoiceToDto {
  @IsString() @IsNotEmpty() @MaxLength(160) name: string;
  /** Lines as the company writes them; required on a full tax invoice (over R5 000). */
  @IsOptional() @IsString() @MaxLength(400) address?: string;
  @IsOptional() @IsString() @MaxLength(20) vatNumber?: string;
}

export class CheckoutDepositDto {
  @IsIn(['return', 'forfeit']) action: 'return' | 'forfeit';
  @Type(() => Number) @IsInt() @Min(1) @Max(MAX_CENTS) amountCents: number;
  @IsOptional() @IsIn(PAYMENT_METHODS) method?: PaymentMethod;
  @IsOptional() @IsString() @MaxLength(300) note?: string;
}

export class SettleDto {
  @IsOptional() @IsObject() @ValidateNested() @Type(() => InvoiceToDto) invoiceTo?: InvoiceToDto;
  /** Email the invoice once issued. Defaults to true when there is an address to send it to. */
  @IsOptional() @IsBoolean() email?: boolean;
  /** Send it here instead of the guest's address on the booking. */
  @IsOptional() @IsEmail() emailTo?: string;
}

export class CheckoutDto extends SettleDto {
  /** Taken at the desk as the guest leaves (card machine, cash, EFT seen). */
  @IsOptional() @IsObject() @ValidateNested() @Type(() => PaymentDto) payment?: PaymentDto;
  @IsOptional() @IsObject() @ValidateNested() @Type(() => CheckoutDepositDto) deposit?: CheckoutDepositDto;
  /** Release card holds and close unpaid links. Default true. */
  @IsOptional() @IsBoolean() releaseCardHolds?: boolean;
  /** Owner or manager: let the guest leave owing (they will pay by EFT). The folio stays open. */
  @IsOptional() @IsBoolean() leaveBalanceOpen?: boolean;
}

export class ReopenDto {
  @IsString() @IsNotEmpty() @MaxLength(300) reason: string;
}

export class SendDocumentDto {
  @IsOptional() @IsEmail() to?: string;
}
