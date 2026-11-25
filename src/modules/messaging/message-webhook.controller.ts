import {
  Controller, ForbiddenException, Get, HttpCode, Logger, NotFoundException, Param, Post, Query, RawBodyRequest, Req,
  ServiceUnavailableException, UnauthorizedException,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { verifySignature } from '@common/webhooks/signature';
import { MessagingService } from './messaging.service';
import { InboundMessage, parseInbound, parseWhatsAppWebhook } from './messaging.rules';

function sameText(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Guests' replies. Both doors fail closed: with no secret configured nothing
 * is accepted, because an unverified post could put words in a guest's mouth
 * in front of the desk.
 *
 * - /webhooks/messages/email and /sms take Suave's own shape, signed with
 *   HMAC-SHA256 of the raw body in `x-suave-signature` (MESSAGE_INBOUND_SECRET).
 * - /webhooks/messages/whatsapp is Meta's Cloud API webhook: the GET handshake
 *   with WHATSAPP_VERIFY_TOKEN, and `x-hub-signature-256` with WHATSAPP_APP_SECRET.
 *
 * A verified message that matches no thread still gets a 200, so the sender
 * does not retry it forever.
 */
@Controller('webhooks/messages')
export class MessageWebhookController {
  private readonly log = new Logger('MessageWebhook');

  constructor(private readonly messaging: MessagingService) {}

  @Get('whatsapp')
  handshake(@Query('hub.mode') mode: string, @Query('hub.verify_token') token: string, @Query('hub.challenge') challenge: string) {
    const expected = process.env.WHATSAPP_VERIFY_TOKEN;
    if (!expected) throw new ServiceUnavailableException('WhatsApp webhook not configured');
    if (mode !== 'subscribe' || !token || !sameText(token, expected)) throw new ForbiddenException();
    return challenge;
  }

  @Post(':channel') @HttpCode(200) @Throttle({ default: { limit: 300, ttl: 60_000 } })
  async receive(@Param('channel') channel: string, @Req() req: RawBodyRequest<Request>) {
    const raw = req.rawBody;
    let messages: InboundMessage[];
    if (channel === 'whatsapp') {
      const secret = process.env.WHATSAPP_APP_SECRET;
      if (!secret) return this.unconfigured(channel);
      const header = String(req.headers['x-hub-signature-256'] ?? '');
      const expected = raw ? `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}` : '';
      if (!raw || !header || !sameText(header, expected)) return this.refuse(channel);
      messages = parseWhatsAppWebhook(req.body);
    } else if (channel === 'email' || channel === 'sms') {
      const secret = process.env.MESSAGE_INBOUND_SECRET;
      if (!secret) return this.unconfigured(channel);
      const header = req.headers['x-suave-signature'];
      if (!raw || !verifySignature(raw, Array.isArray(header) ? header[0] : header, secret)) return this.refuse(channel);
      const one = parseInbound(channel, req.body);
      messages = one ? [one] : [];
    } else {
      throw new NotFoundException();
    }
    let routed = 0;
    for (const m of messages) {
      const out = await this.messaging.receive(m);
      if (out.routed) routed++;
    }
    return { received: messages.length, routed };
  }

  private unconfigured(channel: string): never {
    this.log.error(`${channel} inbound webhook refused: its secret is not configured`);
    throw new ServiceUnavailableException('Webhook secret not configured');
  }

  private refuse(channel: string): never {
    this.log.warn(`${channel} inbound webhook refused: bad signature`);
    throw new UnauthorizedException('Invalid webhook');
  }
}
