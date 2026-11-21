import { createDecipheriv } from 'node:crypto';
import { Operation, Outcome, ProviderEvent, WebhookVerdict } from './payment-provider.interface';

/**
 * The pure half of the Peach Payments integration: amounts, result codes,
 * which host is a sandbox, and webhook decryption. Kept apart from the HTTP
 * calls so all of it is tested without a network.
 *
 * Peach's Payments API (COPYandPAY checkouts plus server-to-server follow-ups)
 * is built on the ACI Open Payment Platform, so its codes and webhook format
 * are ACI's: paymentType DB (sale), PA (pre-authorisation), CP (capture),
 * RV (reversal, i.e. void) and RF (refund).
 */

export const PAYMENT_TYPES: Record<Operation, string> = {
  sale: 'DB', authorization: 'PA', capture: 'CP', void: 'RV', refund: 'RF',
};
const OPERATIONS: Record<string, Operation> = Object.fromEntries(
  Object.entries(PAYMENT_TYPES).map(([op, code]) => [code, op as Operation]),
);

export const SANDBOX_BASE = 'https://testsecure.peachpayments.com';

/** Cents to the gateway's "1234.50". Integer arithmetic: no float ever touches money. */
export function amountString(cents: number): string {
  if (!Number.isInteger(cents) || cents < 0) throw new Error(`Not a whole number of cents: ${cents}`);
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
}

/** The gateway's "1234.5" or "1234.50" to cents; null when it is not a plain amount. */
export function centsOf(amount: unknown): number | null {
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(amount ?? '').trim());
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? '0').padEnd(2, '0'));
}

// ACI's published result-code groups. Order matters: review is a kind of success.
const SUCCESS = /^(000\.000\.|000\.100\.1|000\.[36]|000\.400\.[1][12]0)/;
const REVIEW = /^(000\.400\.0[^3]|000\.400\.100)/;
const PENDING = /^(000\.200|800\.400\.5|100\.400\.500)/;

export function classify(code: string | undefined, description?: string): Pick<Outcome, 'status' | 'review' | 'code' | 'message'> {
  const c = code ?? '';
  if (SUCCESS.test(c)) return { status: 'succeeded', code: c, message: description };
  if (REVIEW.test(c)) return { status: 'succeeded', review: true, code: c, message: description };
  if (PENDING.test(c)) return { status: 'pending', code: c, message: description };
  return { status: 'failed', code: c || undefined, message: description || 'The card was not accepted.' };
}

/** Turns a gateway payment object (a response or a webhook payload) into an outcome. */
export function outcomeOf(p: any): Outcome & { operation?: Operation } {
  const cls = classify(p?.result?.code, p?.result?.description);
  const cents = centsOf(p?.amount);
  return {
    ...cls,
    providerRef: typeof p?.id === 'string' ? p.id : undefined,
    amountCents: cents ?? undefined,
    operation: OPERATIONS[String(p?.paymentType ?? '')],
  };
}

/**
 * Live keys are refused outside production, and the live host is refused
 * unless it was asked for in production: a development machine pointed at
 * the real gateway by a copied .env takes real money from real cards.
 */
export function baseProblem(base: string, env: { NODE_ENV?: string; PEACH_MODE?: string }): string | null {
  let host: string;
  try {
    host = new URL(base).host;
  } catch {
    return `PEACH_BASE is not a URL: ${base}`;
  }
  const sandbox = /(^|[.-])(test|sandbox)/i.test(host);
  const live = env.PEACH_MODE === 'live';
  if (!sandbox && !live) return `PEACH_BASE ${host} is not a Peach sandbox host. Set PEACH_MODE=live (production only) to take real payments.`;
  if (live && env.NODE_ENV !== 'production') return 'PEACH_MODE=live is refused outside production.';
  if (live && sandbox) return `PEACH_MODE=live but PEACH_BASE ${host} is a sandbox host.`;
  return null;
}

const header = (h: Record<string, string | string[] | undefined>, name: string): string | undefined => {
  const v = h[name] ?? h[name.toLowerCase()];
  return Array.isArray(v) ? v[0] : v;
};

/**
 * Peach (ACI) webhooks are not signed but encrypted: AES-256-GCM, key from
 * the dashboard as hex, IV and authentication tag in headers, body as hex.
 * A successful decryption is the authentication: GCM refuses a body or tag
 * that was altered, and nobody without the key can produce one that passes.
 * It does not stop a captured notification being sent again, which is why
 * every event is applied at most once by its gateway id.
 */
export function decryptWebhook(
  headers: Record<string, string | string[] | undefined>, rawBody: Buffer | string, secretHex: string | undefined,
): WebhookVerdict {
  if (!secretHex) return { ok: false, reason: 'missing_secret' };
  const iv = header(headers, 'x-initialization-vector');
  const tag = header(headers, 'x-authentication-tag');
  if (!iv || !tag) return { ok: false, reason: 'missing_headers' };
  const body = (Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody).trim();
  let text: string;
  try {
    const key = Buffer.from(secretHex, 'hex');
    if (key.length !== 32) return { ok: false, reason: 'missing_secret' };
    const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'hex'));
    d.setAuthTag(Buffer.from(tag, 'hex'));
    text = Buffer.concat([d.update(Buffer.from(body, 'hex')), d.final()]).toString('utf8');
  } catch {
    return { ok: false, reason: 'bad_signature' };
  }
  let msg: any;
  try {
    msg = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'unreadable' };
  }
  // Registrations and risk notices carry no money; acknowledge and ignore them.
  if (msg?.type !== 'PAYMENT' || !msg.payload) return { ok: true, events: [] };
  const o = outcomeOf(msg.payload);
  if (!o.operation || !o.providerRef) return { ok: true, events: [] };
  const event: ProviderEvent = {
    eventId: o.providerRef,
    paymentId: typeof msg.payload.merchantTransactionId === 'string' ? msg.payload.merchantTransactionId : null,
    referencedRef: typeof msg.payload.referencedId === 'string' ? msg.payload.referencedId : null,
    operation: o.operation,
    outcome: { status: o.status, providerRef: o.providerRef, amountCents: o.amountCents, code: o.code, message: o.message, review: o.review },
  };
  return { ok: true, events: [event] };
}
