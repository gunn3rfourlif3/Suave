/**
 * Card payments in Suave's own vocabulary (collect, authorise, capture, void,
 * refund), not any one gateway's, so provider-isms never reach folios or the
 * ledger. Adapted from PMS0.3's interface, which had only collect and payout:
 * a guaranteed booking or a damage hold needs money reserved on a card
 * without being taken, and that is the whole of what this adds.
 *
 * Amounts are integer cents everywhere (Locare's interface used rands).
 *
 * The card itself is never seen by Suave: collect and authorise open a hosted
 * checkout that the guest completes on the gateway's own form, which keeps the
 * property at PCI SAQ-A. Capture, void and refund are server-to-server calls
 * against the gateway's id for the original payment.
 */

export type PaymentIntent = 'sale' | 'authorization';
export type Operation = PaymentIntent | 'capture' | 'void' | 'refund';

export interface CheckoutRequest {
  /** Our payment id. Sent as the merchant reference, so every webhook names it. */
  paymentId: string;
  amountCents: number;
  currency: string; // 'ZAR'
  guestEmail?: string | null;
  guestName?: string | null;
  /** Where the hosted form sends the guest when they are done. */
  resultUrl: string;
}

export interface CheckoutSession {
  checkoutId: string;
  /** The gateway's card form script, when the gateway embeds one in our page. */
  widgetUrl?: string;
  /** Subresource integrity for widgetUrl, when the gateway supplies it. */
  integrity?: string;
  /** No gateway: the guest page shows approve and decline buttons instead (development only). */
  dev?: boolean;
  /** Card schemes the form accepts, for the guest page. */
  brands: string[];
  /** After this the checkout id is dead and a new one is needed. */
  expiresAt: Date;
}

/**
 * What the gateway said. `pending` means it has not decided (3-D Secure still
 * running, a timeout): nothing is posted and the webhook settles it later.
 */
export interface Outcome {
  status: 'succeeded' | 'pending' | 'failed';
  /** The gateway's id for this transaction (the payment, capture or refund). */
  providerRef?: string;
  amountCents?: number;
  code?: string;
  message?: string;
  /** Approved, but the gateway's risk rules want a person to look at it. */
  review?: boolean;
}

export interface FollowUpRequest {
  paymentId: string;
  /** The gateway's id for the original sale or authorisation. */
  providerRef: string;
  amountCents: number;
  currency: string;
}

/** One verified notification, already decrypted or signature-checked. */
export interface ProviderEvent {
  /** The gateway's transaction id: the same event delivered twice has the same id. */
  eventId: string;
  /** Our payment id, from the merchant reference. */
  paymentId: string | null;
  /** For a capture, void or refund: the gateway's id of the payment it acts on. */
  referencedRef?: string | null;
  operation: Operation;
  outcome: Outcome;
}

export type WebhookVerdict =
  | { ok: true; events: ProviderEvent[] }
  | { ok: false; reason: 'missing_secret' | 'missing_headers' | 'bad_signature' | 'unreadable' };

export const PAYMENT_PROVIDER = Symbol('PAYMENT_PROVIDER');

export interface PaymentProvider {
  readonly name: 'peach' | 'dev';
  /** Take the money now (a deposit, the balance). */
  collect(req: CheckoutRequest): Promise<CheckoutSession>;
  /** Reserve it on the card without taking it (a guarantee, a damage hold). */
  authorize(req: CheckoutRequest): Promise<CheckoutSession>;
  /** How a checkout ended, once the guest comes back from the hosted form. */
  result(checkoutId: string, resourcePath?: string): Promise<Outcome & { operation?: PaymentIntent }>;
  capture(req: FollowUpRequest): Promise<Outcome>;
  /** Release an authorisation that was never captured. */
  void(req: FollowUpRequest): Promise<Outcome>;
  refund(req: FollowUpRequest): Promise<Outcome>;
  verifyWebhook(headers: Record<string, string | string[] | undefined>, rawBody: Buffer | string): WebhookVerdict;
}
