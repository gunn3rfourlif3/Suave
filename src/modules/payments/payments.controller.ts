import { Body, Controller, Get, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '@modules/auth/jwt-auth.guard';
import { RolesGuard } from '@modules/auth/roles.guard';
import { Roles } from '@modules/auth/roles.decorator';
import { PaymentsService } from './payments.service';
import { CaptureDto, CardRefundDto, RequestPaymentDto } from './payments.dto';

/**
 * The desk asks for money and releases card holds; charging a hold and
 * refunding are for owners and managers (the service checks that too).
 * Housekeeping and maintenance see no money.
 */
const DESK = ['vendor_owner', 'manager', 'front_desk'] as const;
const OWNERS = ['vendor_owner', 'manager'] as const;
const uuid = new ParseUUIDPipe({ version: '4' });

@UseGuards(JwtAuthGuard, RolesGuard)
@Controller()
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Get('reservations/:id/payments') @Roles(...DESK)
  list(@Param('id', uuid) id: string) {
    return this.payments.list(id);
  }

  @Post('reservations/:id/payments') @Roles(...DESK)
  request(@Param('id', uuid) id: string, @Body() body: RequestPaymentDto) {
    return this.payments.request(id, body);
  }

  @Post('payments/:id/cancel') @Roles(...DESK)
  cancel(@Param('id', uuid) id: string) {
    return this.payments.cancel(id);
  }

  @Post('payments/:id/release') @Roles(...DESK)
  release(@Param('id', uuid) id: string) {
    return this.payments.release(id);
  }

  @Post('payments/:id/capture') @Roles(...OWNERS)
  capture(@Param('id', uuid) id: string, @Body() body: CaptureDto) {
    return this.payments.capture(id, body);
  }

  @Post('payments/:id/refund') @Roles(...OWNERS)
  refund(@Param('id', uuid) id: string, @Body() body: CardRefundDto) {
    return this.payments.refund(id, body);
  }
}
