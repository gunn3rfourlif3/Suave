import {
  BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { randomBytes } from 'node:crypto';
import { TenantContextService } from '@common/tenancy/tenant-context.service';
import { TenantRunner } from '@common/tenancy/tenant-runner.service';
import { rowsOf } from '@common/database/rows';
import { formatDate } from '../rates/quote.engine';
import { FolioService, MONEY_OWNERS } from '../ledger/folio.service';
import {
  Operation, Outcome, PAYMENT_PROVIDER, PaymentProvider, ProviderEvent,
} from '@providers/payment/payment-provider.interface';
import { DevPaymentProvider } from '@providers/payment/dev.provider';
import {
  AUTH_VALID_DAYS, captureProblem, folioKind, intentOf, isOpen, isSettled, linkExpiry, PAYABLE_STATUSES,
  PaymentStatus, Purpose, PURPOSE_LABELS, refundableCents, refundProblem, STATUS_LABELS, suggestedCents, takenCents,
  transitionProblem, voidProblem,
} from './payment.rules';
import { CaptureDto, CardRefundDto, RequestPaymentDto } from './payments.dto';

type Source = 'staff' | 'guest' | 'webhook' | 'job';

interface PaymentRow {
  id: string; reservationId: string; purpose: Purpose; intent: 'sale' | 'authorization'; status: PaymentStatus;
  provider: string; currency: string; amountCents: string; capturedCents: string; refundedCents: string;
  providerRef: string | null; checkoutId: string | null; checkoutExpiresAt: Date | null; payToken: string;
  linkExpiresAt: Date; authorizedAt: Date | null; authorizedUntil: Date | null; completedAt: Date | null;
  failureMessage: string | null; review: boolean; note: string | null; createdAt: Date;
}

interface StayRow {
  id: string; reference: string; status: string; checkIn: string; checkOut: string; totalCents: string;
  guestName: string; guestEmail: string | null; holdExpiresAt: Date | null; roomName: string;
  propertyName: string; depositBps: number; damageHoldCents: string;
}

const COLS = `p.id, p.reservation_id AS "reservationId", p.purpose, p.intent, p.status, p.provider, p.currency,
  p.amount_cents AS "amountCents", p.captured_cents AS "capturedCents", p.refunded_cents AS "refundedCents",
  p.provider_ref AS "providerRef", p.checkout_id AS "checkoutId", p.checkout_expires_at AS "checkoutExpiresAt",
  p.pay_token AS "payToken", p.link_expires_at AS "linkExpiresAt", p.authorized_at AS "authorizedAt",
  p.authorized_until AS "authorizedUntil", p.completed_at AS "completedAt", p.failure_message AS "failureMessage",
  p.review, p.note, p.created_at AS "createdAt"`;

const DESK_RELEASE = ['vendor_owner', 'manager', 'front_desk'];
const rand = (c: number) => `R${(c / 100).toFixed(2)}`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Card payments on a stay. The desk asks for money (a link the guest opens),
 * the guest pays on the gateway's form, and the outcome arrives twice: from
 * the guest's browser coming back, and from the gateway's webhook. Whichever
 * comes first applies it; the other finds the gateway transaction already
 * recorded and does nothing (uq_payment_events_applied).
 *
 * Every change to a payment happens under its row lock, and money reaches the
 * folio through FolioService in the same transaction, so a payment marked
 * paid and its folio posting cannot exist one without the other.
 *
 * The gateway is called inside the request transaction. If the transaction
 * then fails, the gateway has acted and Suave has not recorded it; the
 * webhook for that transaction finds the payment unchanged and applies it.
 */
@Injectable()
export class PaymentsService {
  private readonly log = new Logger('Payments');

  constructor(
    private readonly tenant: TenantContextService,
    private readonly runner: TenantRunner,
    private readonly folios: FolioService,
    @InjectDataSource() private readonly ds: DataSource,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    private readonly dev: DevPaymentProvider,
  ) {}

  private q<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.tenant.getManager().query(sql, params).then(rowsOf<T>);
  }

  private get webBase() {
    return (process.env.WEB_BASE ?? 'http://localhost:3101').replace(/\/$/, '');
  }
  private payUrl(token: string) { return `${this.webBase}/pay/${token}`; }

  // ---- desk ----

  async list(reservationId: string) {
    const stay = await this.stay(reservationId);
    const rows = await this.q<PaymentRow>(`SELECT ${COLS} FROM payments p WHERE p.reservation_id = $1 ORDER BY p.created_at, p.id`, [reservationId]);
    const events = rows.length
      ? await this.q(
        `SELECT e.payment_id AS "paymentId", e.operation, e.outcome, e.amount_cents AS "amountCents", e.message, e.source,
                e.created_at AS "at", u.name AS actor
           FROM payment_events e LEFT JOIN users u ON u.id = e.actor_user_id
          WHERE e.payment_id = ANY($1::uuid[]) ORDER BY e.created_at, e.id`,
        [rows.map((r) => r.id)],
      )
      : [];
    const outstanding = await this.folios.outstanding(reservationId);
    const suggest = Object.fromEntries((['deposit', 'balance', 'guarantee', 'damage_hold'] as Purpose[]).map((p) => [p, suggestedCents(p, {
      totalCents: Number(stay.totalCents), depositBps: stay.depositBps, damageHoldCents: Number(stay.damageHoldCents), outstandingCents: outstanding,
    })]));
    return {
      provider: this.provider.name,
      payable: PAYABLE_STATUSES.includes(stay.status),
      suggest,
      payments: rows.map((r) => ({
        ...this.present(r),
        events: events.filter((e: any) => e.paymentId === r.id).map((e: any) => ({
          operation: e.operation, outcome: e.outcome, amountCents: e.amountCents === null ? null : Number(e.amountCents),
          message: e.message, source: e.source, at: e.at, actor: e.actor,
        })),
      })),
    };
  }

  async request(reservationId: string, dto: RequestPaymentDto) {
    const stay = await this.stay(reservationId, true);
    if (!PAYABLE_STATUSES.includes(stay.status)) {
      throw new BadRequestException(stay.status === 'enquiry'
        ? 'Hold or confirm the booking before asking for money.'
        : `A ${stay.status.replace('_', ' ')} booking takes no payments.`);
    }
    const amount = dto.amountCents ?? suggestedCents(dto.purpose, {
      totalCents: Number(stay.totalCents), depositBps: stay.depositBps, damageHoldCents: Number(stay.damageHoldCents),
      outstandingCents: await this.folios.outstanding(reservationId),
    });
    if (!amount || amount < 1) {
      throw new BadRequestException({
        deposit: 'This property asks for no deposit. Set a deposit share on the property, or type an amount.',
        balance: 'Nothing is owed on this stay.',
        guarantee: 'This stay has no price to guarantee. Type an amount.',
        damage_hold: 'This property has no damage hold set. Set one on the property, or type an amount.',
      }[dto.purpose]);
    }
    const token = randomBytes(32).toString('base64url');
    const expires = linkExpiry(new Date(), stay.status === 'hold' ? stay.holdExpiresAt : null);
    await this.q('SAVEPOINT payment_request');
    let row: { id: string };
    try {
      [row] = await this.q(
        `INSERT INTO payments (vendor_id, reservation_id, purpose, intent, provider, amount_cents, pay_token, link_expires_at, note, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
        [this.vendor(), reservationId, dto.purpose, intentOf(dto.purpose), this.provider.name, amount, token, expires,
          dto.note?.trim() || null, this.userId()],
      );
      await this.q('RELEASE SAVEPOINT payment_request');
    } catch (e: any) {
      await this.q('ROLLBACK TO SAVEPOINT payment_request');
      if (e?.code === '23505') {
        throw new ConflictException(`This booking already has a ${PURPOSE_LABELS[dto.purpose].toLowerCase()} waiting or held. Cancel or release that one first.`);
      }
      throw e;
    }
    await this.event(row.id, 'request', 'recorded', 'staff', { amountCents: amount, message: dto.note?.trim() || null });
    return this.one(row.id);
  }

  /** Close a link the guest has not used. */
  async cancel(paymentId: string) {
    const p = await this.lock(paymentId);
    if (!isOpen(p.status)) throw new BadRequestException(`This payment is ${STATUS_LABELS[p.status].toLowerCase()}; there is no link to cancel.`);
    await this.setStatus(p, 'cancelled');
    await this.event(p.id, 'cancel', 'recorded', 'staff', {});
    return this.one(p.id);
  }

  /** Take some or all of a card hold: a no-show or cancellation fee, or damage. */
  async capture(paymentId: string, dto: CaptureDto) {
    this.require(MONEY_OWNERS, 'Only an owner or manager can charge a card hold.');
    const p = await this.lock(paymentId);
    const cents = dto.amountCents ?? Number(p.amountCents);
    const problem = captureProblem(this.figures(p), cents);
    if (problem) throw new BadRequestException(problem);
    const o = await this.provider.capture({ paymentId: p.id, providerRef: p.providerRef!, amountCents: cents, currency: p.currency });
    await this.apply(p, 'capture', { ...o, amountCents: cents }, 'staff', dto.reason.trim());
    return this.after(p.id, o, 'capture');
  }

  /** Give a card hold back without taking anything. */
  async release(paymentId: string) {
    this.require(DESK_RELEASE, 'Only the desk, a manager or the owner can release a card hold.');
    const p = await this.lock(paymentId);
    const problem = voidProblem(this.figures(p));
    if (problem) throw new BadRequestException(problem);
    const o = await this.provider.void({ paymentId: p.id, providerRef: p.providerRef!, amountCents: Number(p.amountCents), currency: p.currency });
    await this.apply(p, 'void', o, 'staff');
    return this.after(p.id, o, 'release');
  }

  async refund(paymentId: string, dto: CardRefundDto) {
    this.require(MONEY_OWNERS, 'Only an owner or manager can refund.');
    const p = await this.lock(paymentId);
    // Checked under the folio's lock, held until this transaction ends.
    const room = await this.folios.refundRoom(p.reservationId);
    const problem = refundProblem(this.figures(p), dto.amountCents, room, p.purpose);
    if (problem) throw new BadRequestException(problem);
    const o = await this.provider.refund({ paymentId: p.id, providerRef: p.providerRef!, amountCents: dto.amountCents, currency: p.currency });
    await this.apply(p, 'refund', { ...o, amountCents: dto.amountCents }, 'staff', dto.reason.trim());
    return this.after(p.id, o, 'refund');
  }

  /**
   * A booking changed status. Cancelled or no-show: unused links close at
   * once. Cancelled: card holds are released too, unless the desk keeps them
   * to charge a fee. A no-show keeps its holds, because charging the
   * guarantee is the point of having one. Never throws: the booking's own
   * change has happened, and a gateway that is down must not undo it.
   */
  async onReservationStatus(reservationId: string, to: string, o: { releaseHolds: boolean }): Promise<string[]> {
    if (to !== 'cancelled' && to !== 'no_show') return [];
    const warnings: string[] = [];
    const rows = await this.q<PaymentRow>(
      `SELECT ${COLS} FROM payments p WHERE p.reservation_id = $1 AND p.status IN ('pending','failed','authorized') FOR UPDATE`,
      [reservationId],
    );
    for (const p of rows) {
      if (isOpen(p.status)) {
        await this.setStatus(p, 'cancelled');
        await this.event(p.id, 'cancel', 'recorded', 'staff', { message: 'The booking no longer takes payment' });
      } else if (to === 'cancelled' && o.releaseHolds) {
        const out = await this.provider.void({ paymentId: p.id, providerRef: p.providerRef!, amountCents: Number(p.amountCents), currency: p.currency })
          .catch((e) => ({ status: 'failed' as const, message: String(e?.message ?? e) }));
        await this.apply(p, 'void', out, 'staff', 'Booking cancelled');
        if (out.status !== 'succeeded') warnings.push(`The ${PURPOSE_LABELS[p.purpose].toLowerCase()} of ${rand(Number(p.amountCents))} is still held on the card: ${out.message ?? 'the gateway did not release it'}.`);
      }
    }
    return warnings;
  }

  // ---- the guest's page (no session: found by token, served in the vendor's context) ----

  async guestPage(token: string) {
    const found = await this.byToken(token);
    return this.runner.runInVendorContext(found.vendorId, () => this.guestView(found.paymentId, true));
  }

  async guestResult(token: string) {
    const found = await this.byToken(token);
    return this.runner.runInVendorContext(found.vendorId, async () => {
      const p = await this.lock(found.paymentId);
      if (isOpen(p.status) && p.checkoutId) {
        const o = await this.provider.result(p.checkoutId);
        await this.apply(p, o.operation ?? p.intent, o, 'guest');
      }
      return this.guestView(found.paymentId, false);
    });
  }

  /** The dev gateway's Approve and Decline buttons. */
  async guestDevDecision(token: string, approve: boolean) {
    if (this.provider.name !== 'dev') throw new NotFoundException();
    const found = await this.byToken(token);
    return this.runner.runInVendorContext(found.vendorId, async () => {
      const p = await this.lock(found.paymentId);
      if (!isOpen(p.status) || !p.checkoutId) return this.guestView(p.id, false);
      const o = this.dev.decide(p.checkoutId, approve);
      await this.apply(p, o.operation, o, 'guest');
      return this.guestView(p.id, false);
    });
  }

  private async guestView(paymentId: string, ensureCheckout: boolean) {
    let p = await this.lock(paymentId);
    const stay = await this.stay(p.reservationId);
    const now = new Date();
    if (isOpen(p.status) && p.linkExpiresAt <= now) {
      await this.setStatus(p, 'expired');
      await this.event(p.id, 'expire', 'recorded', 'guest', { message: 'The link ran out unused' });
      p = await this.lock(paymentId);
    }
    let checkout: Record<string, unknown> | null = null;
    let unavailable: string | null = null;
    const payable = PAYABLE_STATUSES.includes(stay.status);
    if (ensureCheckout && isOpen(p.status) && payable) {
      if (p.provider !== this.provider.name) {
        // Asked for through a gateway this API no longer uses: its webhooks would not find it.
        unavailable = 'This payment link is no longer valid. Please ask the property for a new one.';
      } else {
        try {
          // A fresh checkout on every visit: they die after half an hour, and a
          // guest who comes back tomorrow must not meet a dead form. The result
          // of an older one still arrives by webhook, under the same payment id.
          const req = {
            paymentId: p.id, amountCents: Number(p.amountCents), currency: p.currency, guestEmail: stay.guestEmail,
            guestName: stay.guestName, resultUrl: `${this.payUrl(p.payToken)}/done`,
          };
          const s = p.intent === 'sale' ? await this.provider.collect(req) : await this.provider.authorize(req);
          await this.q(`UPDATE payments SET checkout_id = $2, checkout_expires_at = $3, updated_at = now() WHERE id = $1`, [p.id, s.checkoutId, s.expiresAt]);
          checkout = { widgetUrl: s.widgetUrl ?? null, integrity: s.integrity ?? null, brands: s.brands, dev: !!s.dev };
        } catch (e: any) {
          this.log.error(`checkout for payment ${p.id} failed: ${e?.message ?? e}`);
          unavailable = 'Card payments are not available just now. Please try again in a few minutes, or contact the property.';
        }
      }
    }
    return {
      property: stay.propertyName,
      reference: stay.reference,
      guestName: stay.guestName,
      stay: `${formatDate(stay.checkIn)} to ${formatDate(stay.checkOut)} · ${stay.roomName}`,
      purpose: p.purpose,
      purposeLabel: PURPOSE_LABELS[p.purpose],
      intent: p.intent,
      amountCents: Number(p.amountCents),
      currency: p.currency,
      status: p.status,
      // Nothing about other payments, the folio or the guest beyond what they typed.
      failureMessage: p.status === 'failed' ? p.failureMessage : null,
      payable: payable && isOpen(p.status),
      linkExpiresAt: p.linkExpiresAt,
      checkout,
      unavailable,
    };
  }

  // ---- the gateway's webhook ----

  /** Returns how many events were applied; refuses (false) when the notification cannot be trusted. */
  async webhook(providerName: string, headers: Record<string, string | string[] | undefined>, rawBody: Buffer | string | undefined) {
    if (providerName !== this.provider.name) return { trusted: false as const, reason: 'not_this_gateway' };
    if (rawBody === undefined) return { trusted: false as const, reason: 'unreadable' };
    const verdict = this.provider.verifyWebhook(headers, rawBody);
    if (!verdict.ok) return { trusted: false as const, reason: verdict.reason };
    let applied = 0;
    for (const ev of verdict.events) {
      const [found] = await this.ds.query(
        `SELECT * FROM payment_for_event($1, $2::uuid, $3)`,
        [this.provider.name, ev.paymentId && UUID.test(ev.paymentId) ? ev.paymentId : null, ev.referencedRef ?? null],
      );
      // Not ours (another system on the same merchant account): acknowledged, so the gateway stops retrying.
      if (!found) continue;
      await this.runner.runInVendorContext(found.vendorId, async () => {
        const p = await this.lock(found.paymentId);
        if (await this.apply(p, ev.operation, ev.outcome, 'webhook', null, ev)) applied++;
      });
    }
    return { trusted: true as const, applied };
  }

  // ---- the release job ----

  async releaseLapsed(paymentId: string) {
    const p = await this.lock(paymentId);
    if (p.status !== 'authorized') return false;
    const o = await this.provider.void({ paymentId: p.id, providerRef: p.providerRef!, amountCents: Number(p.amountCents), currency: p.currency });
    await this.apply(p, 'void', o, 'job', 'The hold on the booking lapsed');
    return o.status === 'succeeded';
  }

  // ---- applying an outcome ----

  /**
   * Applies what the gateway said about one operation. Returns true when it
   * changed something. Safe to call twice with the same transaction: the
   * second finds it recorded and returns false.
   */
  private async apply(p: PaymentRow, op: Operation, o: Outcome, source: Source, note: string | null = null, ev?: ProviderEvent): Promise<boolean> {
    const txn = o.providerRef ?? ev?.eventId ?? null;
    if (o.status === 'succeeded' && txn) {
      const [seen] = await this.q(
        `SELECT 1 FROM payment_events WHERE payment_id = $1 AND operation = $2 AND provider_txn_id = $3 AND outcome = 'succeeded'`,
        [p.id, op, txn],
      );
      if (seen) return false;
    }
    const base = { txn, amountCents: o.amountCents ?? null, code: o.code ?? null };
    if (o.status !== 'succeeded') {
      // Not decided, or refused: recorded, and an open link shows the guest why.
      if (o.status === 'failed' && (op === 'sale' || op === 'authorization') && isOpen(p.status)) {
        await this.q(`UPDATE payments SET status = 'failed', failure_message = $2, updated_at = now() WHERE id = $1`, [p.id, o.message ?? 'The card was not accepted.']);
      }
      await this.event(p.id, op, o.status, source, { ...base, message: [note, o.message].filter(Boolean).join(' · ') || null });
      return o.status === 'failed';
    }

    const figures = this.figures(p);
    const desc = (what: string) => [what, PURPOSE_LABELS[p.purpose], txn].filter(Boolean).join(' · ');
    let postingId: string | null = null;
    let message = note;
    let review = !!o.review;

    switch (op) {
      case 'sale':
      case 'authorization': {
        if (op !== p.intent) {
          await this.event(p.id, op, 'recorded', source, { ...base, message: `The gateway reported a ${op} on a ${p.intent} request; not applied` });
          return false;
        }
        const amount = o.amountCents ?? Number(p.amountCents);
        if (amount !== Number(p.amountCents)) review = true;
        if (!isOpen(p.status)) {
          // Money moved on a link Suave had already closed (paid twice in two
          // tabs, or just as it expired). It is real, so it is recorded, and
          // flagged for a person to give back.
          review = true;
          message = [message, `Paid after the request was ${STATUS_LABELS[p.status].toLowerCase()}: check and refund it`].filter(Boolean).join(' · ');
          if (op === 'sale') {
            postingId = await this.folios.gatewayMovement(p.reservationId, { kind: folioKind(p.purpose, 'in'), amountCents: amount, description: desc('Card payment (duplicate)'), externalRef: txn });
          }
          await this.q(`UPDATE payments SET review = true, updated_at = now() WHERE id = $1`, [p.id]);
          await this.event(p.id, op, 'succeeded', source, { ...base, amountCents: amount, message, postingId });
          return true;
        }
        if (op === 'sale') {
          postingId = await this.folios.gatewayMovement(p.reservationId, { kind: folioKind(p.purpose, 'in'), amountCents: amount, description: desc('Card payment'), externalRef: txn });
          await this.q(
            `UPDATE payments SET status = 'paid', amount_cents = $2, provider_ref = $3, completed_at = now(), failure_message = NULL,
                    review = review OR $4, updated_at = now() WHERE id = $1`,
            [p.id, amount, txn, review],
          );
        } else {
          await this.q(
            `UPDATE payments SET status = 'authorized', amount_cents = $2, provider_ref = $3, authorized_at = now(),
                    authorized_until = now() + make_interval(days => $4::int), failure_message = NULL,
                    review = review OR $5, updated_at = now() WHERE id = $1`,
            [p.id, amount, txn, AUTH_VALID_DAYS, review],
          );
        }
        if (p.purpose === 'deposit' || p.purpose === 'guarantee') await this.confirmWebsiteHold(p.reservationId);
        break;
      }
      case 'capture': {
        const amount = o.amountCents ?? Number(p.amountCents);
        if (p.status !== 'authorized' || captureProblem(figures, amount)) {
          await this.event(p.id, op, 'recorded', source, { ...base, message: `A capture the gateway reported could not be applied to a payment that is ${STATUS_LABELS[p.status].toLowerCase()}` });
          await this.q(`UPDATE payments SET review = true, updated_at = now() WHERE id = $1`, [p.id]);
          return false;
        }
        postingId = await this.folios.gatewayMovement(p.reservationId, {
          kind: folioKind(p.purpose, 'in'), amountCents: amount,
          description: desc(p.purpose === 'damage_hold' ? 'Damage hold charged' : 'Card guarantee charged') + (note ? ` · ${note}` : ''), externalRef: txn,
        });
        await this.q(`UPDATE payments SET status = 'captured', captured_cents = $2, completed_at = now(), updated_at = now() WHERE id = $1`, [p.id, amount]);
        break;
      }
      case 'void': {
        if (transitionProblem(p.status, 'voided')) {
          await this.event(p.id, op, 'recorded', source, { ...base, message: `A release the gateway reported on a payment that is ${STATUS_LABELS[p.status].toLowerCase()}` });
          return false;
        }
        await this.q(`UPDATE payments SET status = 'voided', completed_at = now(), updated_at = now() WHERE id = $1`, [p.id]);
        break;
      }
      case 'refund': {
        const amount = o.amountCents ?? 0;
        if (!isSettled(p.status) || amount < 1 || amount > refundableCents(figures)) {
          await this.event(p.id, op, 'recorded', source, { ...base, message: 'A refund the gateway reported does not fit this payment' });
          await this.q(`UPDATE payments SET review = true, updated_at = now() WHERE id = $1`, [p.id]);
          return false;
        }
        try {
          // Its own savepoint: a refund the folio refuses (made on the
          // gateway's dashboard, beyond the credit) is still money that left.
          await this.q('SAVEPOINT payment_refund');
          postingId = await this.folios.gatewayMovement(p.reservationId, {
            kind: folioKind(p.purpose, 'out'), amountCents: amount, description: desc('Card refund') + (note ? ` · ${note}` : ''), externalRef: txn,
          });
          await this.q('RELEASE SAVEPOINT payment_refund');
        } catch (e: any) {
          await this.q('ROLLBACK TO SAVEPOINT payment_refund');
          if (source === 'staff') throw e;
          review = true;
          message = [message, `Refunded at the gateway but not posted to the folio: ${e?.response?.message ?? e?.message ?? e}`].join(' · ');
        }
        await this.q(`UPDATE payments SET refunded_cents = refunded_cents + $2, review = review OR $3, updated_at = now() WHERE id = $1`, [p.id, amount, review]);
        break;
      }
      default:
        return false;
    }
    await this.event(p.id, op, 'succeeded', source, { ...base, message, postingId });
    return true;
  }

  // ---- helpers ----

  /**
   * A booking made on the direct booking site holds its room only until the
   * guest pays; the money arriving is what confirms it. Desk bookings are left
   * alone: a hold the desk made is the desk's to confirm, paid or not.
   * Hold to confirmed keeps the room under the exclusion constraint, so this
   * cannot collide with anything.
   */
  private async confirmWebsiteHold(reservationId: string) {
    const [r] = await this.q(
      `UPDATE reservations SET status = 'confirmed', confirmed_at = now(), hold_expires_at = NULL, updated_at = now()
        WHERE id = $1 AND status = 'hold' AND source = 'website' RETURNING id`,
      [reservationId],
    );
    if (!r) return;
    await this.q(
      `INSERT INTO reservation_events (vendor_id, reservation_id, kind, from_status, to_status, note)
       VALUES ($1, $2, 'status', 'hold', 'confirmed', $3)`,
      [this.vendor(), reservationId, 'Confirmed by the guest’s card payment on the booking site'],
    );
  }

  /**
   * A refusal is answered, not thrown: throwing would roll back the event
   * that records it, and the audit trail would lose what the gateway said.
   */
  private async after(id: string, o: Outcome, what: string) {
    const payment = await this.one(id);
    return {
      ...payment,
      outcome: o.status,
      message: o.status === 'failed' ? (o.message ?? `The gateway refused the ${what}.`)
        : o.status === 'pending' ? 'The gateway has not answered yet. The result will follow.' : null,
    };
  }

  private async one(id: string) {
    const [r] = await this.q<PaymentRow>(`SELECT ${COLS} FROM payments p WHERE p.id = $1`, [id]);
    if (!r) throw new NotFoundException('Payment not found');
    return this.present(r);
  }

  private present(r: PaymentRow) {
    const f = this.figures(r);
    return {
      id: r.id, reservationId: r.reservationId, purpose: r.purpose, purposeLabel: PURPOSE_LABELS[r.purpose], intent: r.intent,
      status: r.status, statusLabel: STATUS_LABELS[r.status], provider: r.provider, currency: r.currency,
      amountCents: f.amountCents, capturedCents: f.capturedCents, refundedCents: f.refundedCents,
      takenCents: takenCents(f), refundableCents: refundableCents(f),
      providerRef: r.providerRef, payUrl: isOpen(r.status) ? this.payUrl(r.payToken) : null,
      linkExpiresAt: r.linkExpiresAt, authorizedUntil: r.authorizedUntil, completedAt: r.completedAt,
      failureMessage: r.failureMessage, review: r.review, note: r.note, createdAt: r.createdAt,
    };
  }

  private figures(r: PaymentRow) {
    return { status: r.status, amountCents: Number(r.amountCents), capturedCents: Number(r.capturedCents), refundedCents: Number(r.refundedCents) };
  }

  private async lock(id: string): Promise<PaymentRow> {
    const [r] = await this.q<PaymentRow>(`SELECT ${COLS} FROM payments p WHERE p.id = $1 FOR UPDATE`, [id]);
    if (!r) throw new NotFoundException('Payment not found');
    return r;
  }

  private async setStatus(p: PaymentRow, to: PaymentStatus) {
    const problem = transitionProblem(p.status, to);
    if (problem) throw new BadRequestException(problem);
    await this.q(`UPDATE payments SET status = $2, updated_at = now() WHERE id = $1`, [p.id, to]);
  }

  private async byToken(token: string): Promise<{ vendorId: string; paymentId: string }> {
    if (!/^[A-Za-z0-9_-]{32,64}$/.test(token)) throw new NotFoundException('This payment link is not valid.');
    const [found] = await this.ds.query(`SELECT * FROM payment_by_token($1)`, [token]);
    if (!found) throw new NotFoundException('This payment link is not valid.');
    return found;
  }

  private async stay(reservationId: string, lock = false): Promise<StayRow> {
    const [row] = await this.q<StayRow>(
      `SELECT r.id, r.reference, r.status, to_char(r.check_in, 'YYYY-MM-DD') AS "checkIn",
              to_char(r.check_out, 'YYYY-MM-DD') AS "checkOut", r.total_cents AS "totalCents", r.guest_name AS "guestName",
              r.guest_email AS "guestEmail", r.hold_expires_at AS "holdExpiresAt", rm.name AS "roomName",
              pr.name AS "propertyName", pr.deposit_bps AS "depositBps", pr.damage_hold_cents AS "damageHoldCents"
         FROM reservations r JOIN rooms rm ON rm.id = r.room_id JOIN properties pr ON pr.id = r.property_id
        WHERE r.id = $1 ${lock ? 'FOR UPDATE OF r' : ''}`,
      [reservationId],
    );
    if (!row) throw new NotFoundException('Reservation not found');
    return { ...row, depositBps: Number(row.depositBps ?? 0) };
  }

  private event(
    paymentId: string, operation: Operation | 'request' | 'cancel' | 'expire', outcome: 'succeeded' | 'failed' | 'pending' | 'recorded',
    source: Source, e: { txn?: string | null; amountCents?: number | null; code?: string | null; message?: string | null; postingId?: string | null },
  ) {
    return this.q(
      `INSERT INTO payment_events (vendor_id, payment_id, operation, outcome, provider_txn_id, amount_cents, code, message, source,
                                   folio_posting_id, actor_user_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [this.vendor(), paymentId, operation, outcome, e.txn ?? null, e.amountCents ?? null, e.code ?? null, e.message ?? null, source,
        e.postingId ?? null, source === 'staff' ? this.userId() : null],
    );
  }

  private require(roles: string[], message: string) {
    const mine = this.tenant.get()?.roles ?? [];
    if (!mine.some((r) => roles.includes(r))) throw new ForbiddenException(message);
  }

  private vendor(): string {
    const v = this.tenant.vendorId;
    if (!v) throw new BadRequestException('Sign in to a property to manage its payments.');
    return v;
  }

  private userId(): string | null {
    return this.tenant.get()?.userId ?? null;
  }
}
