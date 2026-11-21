import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { PaymentsService } from './payments.service';
import { DevDecisionDto } from './payments.dto';

/**
 * The guest's payment page. No session: the guest is not a user. The link's
 * token (32 random bytes) is the only credential, and it opens one payment
 * for one amount; the page shows nothing about the folio or other payments.
 * Throttled harder than the API default because it is open to anyone.
 */
@Throttle({ default: { limit: 30, ttl: 60_000 } })
@Controller('pay')
export class PayController {
  constructor(private readonly payments: PaymentsService) {}

  @Get(':token')
  page(@Param('token') token: string) {
    return this.payments.guestPage(token);
  }

  /**
   * The guest is back from the card form: ask the gateway how it ended. Any
   * body the browser sends (Peach echoes a resourcePath) is ignored; the
   * gateway is asked about this payment's own checkout.
   */
  @Post(':token/result') @HttpCode(200)
  result(@Param('token') token: string) {
    return this.payments.guestResult(token);
  }

  /** Development only: the dev gateway's Approve and Decline (404 with a real gateway). */
  @Post(':token/dev') @HttpCode(200)
  dev(@Param('token') token: string, @Body() body: DevDecisionDto) {
    return this.payments.guestDevDecision(token, body.approve);
  }
}
