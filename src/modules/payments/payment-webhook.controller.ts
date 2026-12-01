import {
  Controller, HttpCode, Logger, NotFoundException, Param, Post, RawBodyRequest, Req, ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { Throttle } from '@nestjs/throttler';
import { PaymentsService } from './payments.service';

/**
 * Gateway notifications. Unlike the copied WebhookSignatureGuard, this fails
 * closed: with no secret configured nothing is accepted, because an
 * unverified "payment succeeded" would post money that never arrived.
 *
 * Verified but unknown events (another system on the same merchant account)
 * get a 200, so the gateway stops retrying them.
 */
@Controller('webhooks/payments')
export class PaymentWebhookController {
  private readonly log = new Logger('PaymentWebhook');

  constructor(private readonly payments: PaymentsService) {}

  // Gateways retry in bursts from a handful of addresses; the default 120 a
  // minute could refuse a real payment notification during a busy hour.
  @Post(':provider') @HttpCode(200) @Throttle({ default: { limit: 600, ttl: 60_000 } })
  async receive(@Param('provider') provider: string, @Req() req: RawBodyRequest<Request>) {
    const raw = req.rawBody ?? (typeof req.body === 'string' ? req.body : undefined);
    const out = await this.payments.webhook(provider, req.headers, raw);
    if (out.trusted) return { received: true, applied: out.applied };
    if (out.reason === 'not_this_gateway') throw new NotFoundException();
    if (out.reason === 'missing_secret') {
      this.log.error(`${provider} webhook refused: its secret is not configured`);
      throw new ServiceUnavailableException('Webhook secret not configured');
    }
    this.log.warn(`${provider} webhook refused: ${out.reason}`);
    throw new UnauthorizedException('Invalid webhook');
  }
}
