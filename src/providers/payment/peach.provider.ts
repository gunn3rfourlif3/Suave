import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import {
  CheckoutRequest, CheckoutSession, FollowUpRequest, Operation, Outcome, PaymentIntent, PaymentProvider, WebhookVerdict,
} from './payment-provider.interface';
import { amountString, baseProblem, decryptWebhook, outcomeOf, PAYMENT_TYPES, SANDBOX_BASE } from './peach-protocol';

/** A COPYandPAY checkout id lives 30 minutes; leave a margin for the guest's form. */
const CHECKOUT_TTL_MS = 25 * 60_000;
const TIMEOUT_MS = 20_000;

/**
 * Peach Payments (ZA), adapted from PMS0.3's checkout-only provider into the
 * full card cycle: COPYandPAY hosted checkouts for sale (DB) and
 * pre-authorisation (PA), then capture (CP), void (RV) and refund (RF)
 * against the gateway's payment id.
 *
 * Configuration: PEACH_BASE (sandbox by default), PEACH_ENTITY_ID,
 * PEACH_ACCESS_TOKEN, PEACH_WEBHOOK_SECRET (hex, from the dashboard).
 * baseProblem() refuses the live host outside production.
 */
@Injectable()
export class PeachPaymentProvider implements PaymentProvider {
  readonly name = 'peach' as const;
  private readonly log = new Logger('Peach');

  /** Replaced in tests; a property rather than a constructor argument so Nest has nothing to inject. */
  fetcher: typeof fetch = (input, init) => fetch(input, init);

  private get base() { return (process.env.PEACH_BASE || SANDBOX_BASE).replace(/\/$/, ''); }
  private get entityId() { return process.env.PEACH_ENTITY_ID ?? ''; }

  /** Called at boot by PaymentModule, so a misconfiguration stops the API rather than a guest's payment. */
  configProblem(): string | null {
    if (!process.env.PEACH_ENTITY_ID || !process.env.PEACH_ACCESS_TOKEN) return 'PEACH_ENTITY_ID and PEACH_ACCESS_TOKEN are required for PAYMENT_PROVIDER=peach.';
    return baseProblem(this.base, process.env);
  }

  collect(req: CheckoutRequest) { return this.checkout(req, 'sale'); }
  authorize(req: CheckoutRequest) { return this.checkout(req, 'authorization'); }

  private async checkout(req: CheckoutRequest, intent: PaymentIntent): Promise<CheckoutSession> {
    const [givenName, ...rest] = (req.guestName ?? '').trim().split(/\s+/);
    const form: Record<string, string> = {
      entityId: this.entityId,
      amount: amountString(req.amountCents),
      currency: req.currency,
      paymentType: PAYMENT_TYPES[intent],
      merchantTransactionId: req.paymentId,
      shopperResultUrl: req.resultUrl,
    };
    if (req.guestEmail) form['customer.email'] = req.guestEmail;
    if (givenName) form['customer.givenName'] = givenName;
    if (rest.length) form['customer.surname'] = rest.join(' ');
    const json = await this.call('POST', '/v1/checkouts', form);
    if (!json?.id) {
      this.log.error(`checkout refused: ${json?.result?.code} ${json?.result?.description}`);
      throw new ServiceUnavailableException('The card gateway would not open a payment form. Try again in a minute.');
    }
    return {
      checkoutId: json.id,
      widgetUrl: `${this.base}/v1/paymentWidgets.js?checkoutId=${encodeURIComponent(json.id)}`,
      integrity: typeof json.integrity === 'string' ? json.integrity : undefined,
      brands: ['VISA', 'MASTER', 'AMEX'],
      expiresAt: new Date(Date.now() + CHECKOUT_TTL_MS),
    };
  }

  async result(checkoutId: string, resourcePath?: string): Promise<Outcome & { operation?: PaymentIntent }> {
    // The guest's browser hands back a resourcePath too. It is ignored: only
    // this checkout's own result is ever fetched, whatever the browser says.
    void resourcePath;
    const own = `/v1/checkouts/${encodeURIComponent(checkoutId)}/payment`;
    const json = await this.call('GET', `${own}?entityId=${encodeURIComponent(this.entityId)}`);
    const o = outcomeOf(json);
    const operation = o.operation === 'sale' || o.operation === 'authorization' ? o.operation : undefined;
    return { ...o, operation };
  }

  capture(req: FollowUpRequest) { return this.followUp('capture', req); }
  void(req: FollowUpRequest) { return this.followUp('void', req); }
  refund(req: FollowUpRequest) { return this.followUp('refund', req); }

  private async followUp(op: Operation, req: FollowUpRequest): Promise<Outcome> {
    const form: Record<string, string> = {
      entityId: this.entityId, paymentType: PAYMENT_TYPES[op], merchantTransactionId: req.paymentId,
    };
    if (op !== 'void') {
      form.amount = amountString(req.amountCents);
      form.currency = req.currency;
    }
    try {
      const json = await this.call('POST', `/v1/payments/${encodeURIComponent(req.providerRef)}`, form);
      const o = outcomeOf(json);
      return { status: o.status, providerRef: o.providerRef, amountCents: o.amountCents ?? req.amountCents, code: o.code, message: o.message, review: o.review };
    } catch (e: any) {
      // A timeout leaves it unknown whether the gateway acted. Pending posts
      // nothing; the webhook (or a retry the gateway refuses) settles it.
      this.log.warn(`${op} ${req.providerRef} unanswered: ${e?.message ?? e}`);
      return { status: 'pending', message: 'The card gateway did not answer. The result will follow.' };
    }
  }

  verifyWebhook(headers: Record<string, string | string[] | undefined>, rawBody: Buffer | string): WebhookVerdict {
    return decryptWebhook(headers, rawBody, process.env.PEACH_WEBHOOK_SECRET);
  }

  private async call(method: 'GET' | 'POST', path: string, form?: Record<string, string>): Promise<any> {
    const res = await this.fetcher(`${this.base}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${process.env.PEACH_ACCESS_TOKEN ?? ''}`,
        ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      },
      body: form ? new URLSearchParams(form).toString() : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    // Declines come back as 400 with a result code in the body: still an answer.
    const json: any = await res.json().catch(() => null);
    if (!json) throw new Error(`peach ${res.status} with no body`);
    return json;
  }
}
