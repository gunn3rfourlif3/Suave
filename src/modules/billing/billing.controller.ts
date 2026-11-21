import { Body, Controller, Get, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '@modules/auth/jwt-auth.guard';
import { RolesGuard } from '@modules/auth/roles.guard';
import { Roles } from '@modules/auth/roles.decorator';
import { BillingService } from './billing.service';
import { CheckoutDto, ReopenDto, SendDocumentDto, SettleDto } from './billing.dto';

/**
 * The front desk checks guests out, settles folios and sends their papers.
 * Reopening a settled folio is for owners and managers (the service checks
 * too, as it does for letting a guest leave owing). Housekeeping and
 * maintenance see no money.
 */
const DESK = ['vendor_owner', 'manager', 'front_desk'] as const;
const OWNERS = ['vendor_owner', 'manager'] as const;
const uuid = new ParseUUIDPipe({ version: '4' });

@UseGuards(JwtAuthGuard, RolesGuard)
@Controller()
export class BillingController {
  constructor(private readonly billing: BillingService) {}

  @Get('reservations/:id/checkout') @Roles(...DESK)
  preview(@Param('id', uuid) id: string) {
    return this.billing.checkoutPreview(id);
  }

  @Post('reservations/:id/checkout') @Roles(...DESK)
  checkout(@Param('id', uuid) id: string, @Body() body: CheckoutDto) {
    return this.billing.checkout(id, body);
  }

  @Post('reservations/:id/folio/settle') @Roles(...DESK)
  settle(@Param('id', uuid) id: string, @Body() body: SettleDto) {
    return this.billing.settle(id, body);
  }

  @Post('reservations/:id/folio/reopen') @Roles(...OWNERS)
  reopen(@Param('id', uuid) id: string, @Body() body: ReopenDto) {
    return this.billing.reopen(id, body);
  }

  @Get('reservations/:id/invoices') @Roles(...DESK)
  invoices(@Param('id', uuid) id: string) {
    return this.billing.invoices(id);
  }

  @Get('invoices/:id') @Roles(...DESK)
  invoice(@Param('id', uuid) id: string) {
    return this.billing.invoice(id);
  }

  @Post('invoices/:id/email') @Roles(...DESK)
  emailInvoice(@Param('id', uuid) id: string, @Body() body: SendDocumentDto) {
    return this.billing.emailInvoice(id, body);
  }

  @Get('folio-postings/:id/receipt') @Roles(...DESK)
  receipt(@Param('id', uuid) id: string) {
    return this.billing.receipt(id);
  }

  @Post('folio-postings/:id/receipt/email') @Roles(...DESK)
  emailReceipt(@Param('id', uuid) id: string, @Body() body: SendDocumentDto) {
    return this.billing.emailReceipt(id, body);
  }
}
