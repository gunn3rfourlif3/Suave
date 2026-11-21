import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { verifySignature } from '@common/webhooks/signature';
import {
  CheckoutRequest, CheckoutSession, FollowUpRequest, Operation, Outcome, PaymentIntent, PaymentProvider, WebhookVerdict,
} from './payment-provider.interface';

/**
 * A gateway that is not there, for development, demos and tests. No network:
 * the guest page shows "Approve" and "Decline" in place of a card form, and
 * capture, void and refund answer at once.
 *
 * Any amount ending in 51 cents is declined (R 100,51), so the failure path
 * can be walked through without a real card. The API refuses to boot with
 * this provider in production (PaymentModule).
 *
 * Its webhook is plain JSON signed with HMAC-SHA256 of the raw body in
 * x-suave-signature, keyed by DEV_PAYMENTS_WEBHOOK_SECRET, so the webhook
 * path can be exercised end to end too.
 */
export const DEV_DECLINE_CENTS = 51;

@Injectable()
export class DevPaymentProvider implements PaymentProvider {
  readonly name = 'dev' as const;
  /** Outcomes decided on the guest page, by checkout id. */
  private readonly decided = new Map<string, Outcome & { operation: PaymentIntent }>();
  private readonly intents = new Map<string, { intent: PaymentIntent; amountCents: number }>();

  collect(req: CheckoutRequest) { return this.checkout(req, 'sale'); }
  authorize(req: CheckoutRequest) { return this.checkout(req, 'authorization'); }

  private async checkout(req: CheckoutRequest, intent: PaymentIntent): Promise<CheckoutSession> {
    const checkoutId = `dev_co_${randomUUID()}`;
    this.intents.set(checkoutId, { intent, amountCents: req.amountCents });
    return { checkoutId, dev: true, brands: ['VISA', 'MASTER'], expiresAt: new Date(Date.now() + 25 * 60_000) };
  }

  /** The guest pressed Approve or Decline. In-memory, so an API restart forgets it (development only). */
  decide(checkoutId: string, approve: boolean): Outcome & { operation: PaymentIntent } {
    const i = this.intents.get(checkoutId);
    if (!i) return { status: 'failed', message: 'That payment form has expired. Open the link again.', operation: 'sale' };
    const declined = !approve || i.amountCents % 100 === DEV_DECLINE_CENTS;
    const o = declined
      ? { status: 'failed' as const, code: '800.100.151', message: 'Declined by the test card.', operation: i.intent }
      : { status: 'succeeded' as const, providerRef: `dev_${i.intent === 'sale' ? 'db' : 'pa'}_${randomUUID()}`, amountCents: i.amountCents, code: '000.100.110', operation: i.intent };
    this.decided.set(checkoutId, o);
    return o;
  }

  async result(checkoutId: string): Promise<Outcome & { operation?: PaymentIntent }> {
    return this.decided.get(checkoutId) ?? { status: 'pending', message: 'Not paid yet.' };
  }

  capture(req: FollowUpRequest) { return this.followUp('capture', req); }
  void(req: FollowUpRequest) { return this.followUp('void', req); }
  refund(req: FollowUpRequest) { return this.followUp('refund', req); }

  private async followUp(op: Operation, req: FollowUpRequest): Promise<Outcome> {
    if (op !== 'void' && req.amountCents % 100 === DEV_DECLINE_CENTS) {
      return { status: 'failed', code: '800.100.151', message: `The test gateway declined the ${op}.` };
    }
    return { status: 'succeeded', providerRef: `dev_${op}_${randomUUID()}`, amountCents: req.amountCents, code: '000.000.000' };
  }

  verifyWebhook(headers: Record<string, string | string[] | undefined>, rawBody: Buffer | string): WebhookVerdict {
    const secret = process.env.DEV_PAYMENTS_WEBHOOK_SECRET;
    if (!secret) return { ok: false, reason: 'missing_secret' };
    const sig = headers['x-suave-signature'];
    if (!sig) return { ok: false, reason: 'missing_headers' };
    if (!verifySignature(rawBody, Array.isArray(sig) ? sig[0] : sig, secret)) return { ok: false, reason: 'bad_signature' };
    let msg: any;
    try {
      msg = JSON.parse(Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody);
    } catch {
      return { ok: false, reason: 'unreadable' };
    }
    const ops: Operation[] = ['sale', 'authorization', 'capture', 'void', 'refund'];
    if (!msg?.eventId || !ops.includes(msg.operation) || !['succeeded', 'failed', 'pending'].includes(msg.status)) {
      return { ok: false, reason: 'unreadable' };
    }
    return {
      ok: true,
      events: [{
        eventId: String(msg.eventId), paymentId: msg.paymentId ?? null, referencedRef: msg.referencedRef ?? null,
        operation: msg.operation,
        outcome: { status: msg.status, providerRef: msg.providerRef ?? String(msg.eventId), amountCents: msg.amountCents, code: msg.code, message: msg.message },
      }],
    };
  }
}
