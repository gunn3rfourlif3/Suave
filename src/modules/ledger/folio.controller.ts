import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '@modules/auth/jwt-auth.guard';
import { RolesGuard } from '@modules/auth/roles.guard';
import { Roles } from '@modules/auth/roles.decorator';
import { FolioService } from './folio.service';
import { LedgerService } from './ledger.service';
import { ChargeDto, CommissionDto, DepositDto, PaymentDto, RefundDto, ReverseDto } from './folio.dto';

/**
 * The front desk charges extras and takes payments. Giving money back,
 * keeping a deposit, recording commission and reversing anything are for
 * owners and managers, and the service checks that too (one deposit endpoint
 * serves both). Housekeeping and maintenance see no money.
 */
const DESK = ['vendor_owner', 'manager', 'front_desk'] as const;
const OWNERS = ['vendor_owner', 'manager'] as const;
const uuid = new ParseUUIDPipe({ version: '4' });

@UseGuards(JwtAuthGuard, RolesGuard)
@Controller()
export class FolioController {
  constructor(
    private readonly folios: FolioService,
    private readonly ledger: LedgerService,
  ) {}

  @Get('reservations/:id/folio') @Roles(...DESK)
  view(@Param('id', uuid) id: string) {
    return this.folios.view(id);
  }

  @Post('reservations/:id/folio/charges') @Roles(...DESK)
  charge(@Param('id', uuid) id: string, @Body() body: ChargeDto) {
    return this.folios.charge(id, body);
  }

  @Post('reservations/:id/folio/payments') @Roles(...DESK)
  payment(@Param('id', uuid) id: string, @Body() body: PaymentDto) {
    return this.folios.payment(id, body);
  }

  @Post('reservations/:id/folio/refunds') @Roles(...OWNERS)
  refund(@Param('id', uuid) id: string, @Body() body: RefundDto) {
    return this.folios.refund(id, body);
  }

  @Post('reservations/:id/folio/deposits') @Roles(...DESK)
  deposit(@Param('id', uuid) id: string, @Body() body: DepositDto) {
    return this.folios.deposit(id, body);
  }

  @Post('reservations/:id/folio/commission') @Roles(...OWNERS)
  commission(@Param('id', uuid) id: string, @Body() body: CommissionDto) {
    return this.folios.commission(id, body);
  }

  /** Charge slept nights now rather than waiting for the nightly job. */
  @Post('reservations/:id/folio/nights') @Roles(...DESK)
  async nights(@Param('id', uuid) id: string) {
    const { posted } = await this.folios.postDueNights(id);
    return { posted, ...(await this.folios.view(id)) };
  }

  @Post('folio-postings/:id/reverse') @Roles(...OWNERS)
  reverse(@Param('id', uuid) id: string, @Body() body: ReverseDto) {
    return this.folios.reverse(id, body);
  }

  @Get('ledger/trial-balance') @Roles(...OWNERS)
  trialBalance(@Query('to') to?: string) {
    return this.ledger.trialBalance({ to: /^\d{4}-\d{2}-\d{2}$/.test(to ?? '') ? to : undefined });
  }
}
