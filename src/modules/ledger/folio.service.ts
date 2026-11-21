import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { TenantContextService } from '@common/tenancy/tenant-context.service';
import { rowsOf } from '@common/database/rows';
import { todayIn } from '../rates/rates.service';
import { formatDate, Quote, vatInside } from '../rates/quote.engine';
import { LedgerService } from './ledger.service';
import {
  balanceOf, depositEffect, guestEffect, KIND_LABELS, Line, nightCharges, nightsDue, OriginalKind,
  PostingAmounts, postingLines, postingProblems, PostingKind, reverseLines, transaction,
} from './folio.engine';
import { ChargeDto, CommissionDto, DepositDto, PaymentDto, RefundDto, ReverseDto } from './folio.dto';

/** Who may give money back or undo what has been posted. */
export const MONEY_OWNERS = ['vendor_owner', 'manager'];
/** A folio takes charges only while the stay holds a room or has happened. */
const CHARGEABLE = ['hold', 'confirmed', 'checked_in', 'checked_out'];
const IN_HOUSE_OR_DONE = ['checked_in', 'checked_out'];
const METHOD_LABELS: Record<string, string> = { cash: 'Cash', eft: 'EFT', card: 'Card', ota: 'Paid via channel', other: 'Other' };

export interface StayRow {
  id: string; reference: string; status: string; propertyId: string; checkIn: string; checkOut: string;
  totalCents: string; quote: Quote | null; guestName: string; roomName: string; timezone: string; levyBps: number;
}
export interface FolioRow { id: string; status: string; currency: string; settledAt?: string | null }
export interface PostingRow {
  id: string; kind: PostingKind; description: string; nightDate: string | null; amountCents: string; vatCents: string;
  levyCents: string; method: string | null; externalRef: string | null; reversesId: string | null;
  reversedById: string | null; originalKind: OriginalKind | null; ledgerTransactionId: string; postedAt: string; actor: string | null;
}

const ref = (folioId: string) => `folio:${folioId}`;

/**
 * Folios: the running account of a stay. Every posting is written in the same
 * transaction as its ledger lines, under the folio's row lock, so the folio's
 * balance and the ledger's guest ledger and deferred revenue for it can never
 * disagree (GET shows `reconciled`, and the specs prove it).
 */
@Injectable()
export class FolioService {
  constructor(
    private readonly tenant: TenantContextService,
    private readonly ledger: LedgerService,
  ) {}

  private q<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.tenant.getManager().query(sql, params).then(rowsOf<T>);
  }

  // ---- reads ----

  async view(reservationId: string) {
    const stay = await this.stay(reservationId);
    const [folio] = await this.q<FolioRow>(
      `SELECT id, status, currency, settled_at AS "settledAt" FROM folios WHERE reservation_id = $1`, [reservationId],
    );
    const postings = folio ? await this.postings(folio.id) : [];
    const ledger = folio ? await this.ledger.stateOf(ref(folio.id)) : { receivable: 0, deferred: 0, depositHeld: 0 };
    const totals = summarise(postings);
    const today = todayIn(stay.timezone);
    const posted = new Set(postings.filter((p) => p.kind === 'room_night').map((p) => p.nightDate));
    const nights = this.schedule(stay).map((n) => ({
      ...n, posted: posted.has(n.date), due: IN_HOUSE_OR_DONE.includes(stay.status) && n.date < today && n.date < stay.checkOut,
    }));
    return {
      folio: folio ? { id: folio.id, status: folio.status, currency: folio.currency, settledAt: folio.settledAt ?? null } : null,
      reservation: {
        id: stay.id, reference: stay.reference, status: stay.status, guestName: stay.guestName, roomName: stay.roomName,
        checkIn: stay.checkIn, checkOut: stay.checkOut, totalCents: Number(stay.totalCents),
      },
      postings: postings.map((p) => ({
        id: p.id, kind: p.kind, label: KIND_LABELS[p.kind], description: p.description, nightDate: p.nightDate,
        amountCents: Number(p.amountCents), vatCents: Number(p.vatCents), levyCents: Number(p.levyCents),
        method: p.method, externalRef: p.externalRef, reversesId: p.reversesId, reversed: !!p.reversedById,
        guestEffectCents: effectOf(p).guest, postedAt: p.postedAt, actor: p.actor,
      })),
      totals,
      nights,
      // What is still to come on the stay: the sold price, less nights already charged.
      toComeCents: nights.filter((n) => !n.posted).reduce((s, n) => s + n.amountCents, 0),
      ledger: { ...ledger, balanceCents: balanceOf(ledger) },
      reconciled: totals.balanceCents === balanceOf(ledger) && totals.depositHeldCents === ledger.depositHeld,
    };
  }

  // ---- writes ----

  async charge(reservationId: string, dto: ChargeDto) {
    const { stay, folio } = await this.open(reservationId);
    if (!CHARGEABLE.includes(stay.status)) throw new BadRequestException(`A ${stay.status.replace('_', ' ')} booking takes no charges.`);
    const qty = dto.quantity ?? 1;
    const each = dto.amountCents;
    const inclusive = each * qty;
    const vat = vatInside(inclusive);
    // Accommodation carries the tourism levy on top, as the stay itself does; extras do not.
    const levy = dto.kind === 'room_charge' ? Math.round(((inclusive - vat) * Math.max(0, stay.levyBps)) / 10_000) : 0;
    const description = qty > 1 ? `${dto.description.trim()} × ${qty}` : dto.description.trim();
    await this.post(folio, { kind: dto.kind, amountCents: inclusive + levy, vatCents: vat, levyCents: levy }, { description });
    return this.view(reservationId);
  }

  async payment(reservationId: string, dto: PaymentDto) {
    const { stay, folio } = await this.open(reservationId);
    if (stay.status === 'enquiry') throw new BadRequestException('Confirm or hold the booking before taking money for it.');
    const description = ['Payment', METHOD_LABELS[dto.method], dto.reference?.trim()].filter(Boolean).join(' · ');
    await this.post(folio, { kind: 'payment', amountCents: dto.amountCents, vatCents: 0, levyCents: 0 },
      { description, method: dto.method, externalRef: dto.reference?.trim() || null });
    return this.view(reservationId);
  }

  async refund(reservationId: string, dto: RefundDto) {
    this.require(MONEY_OWNERS, 'Only an owner or manager can refund.');
    const { folio } = await this.open(reservationId);
    await this.post(folio, { kind: 'refund', amountCents: dto.amountCents, vatCents: 0, levyCents: 0 },
      { description: `Refund · ${METHOD_LABELS[dto.method]} · ${dto.reason.trim()}`, method: dto.method, externalRef: dto.reference?.trim() || null });
    return this.view(reservationId);
  }

  async deposit(reservationId: string, dto: DepositDto) {
    if (dto.action === 'forfeit') this.require(MONEY_OWNERS, 'Only an owner or manager can keep a deposit.');
    const { stay, folio } = await this.open(reservationId);
    if (stay.status === 'enquiry') throw new BadRequestException('Confirm or hold the booking before taking a deposit.');
    const note = dto.note?.trim();
    if (dto.action === 'forfeit') {
      if (!note) throw new BadRequestException('Say why the deposit is being kept.');
      const vat = vatInside(dto.amountCents);
      await this.post(folio, { kind: 'deposit_forfeited', amountCents: dto.amountCents, vatCents: vat, levyCents: 0 },
        { description: `Damage deposit kept · ${note}` });
    } else {
      const kind = dto.action === 'hold' ? 'deposit_held' : 'deposit_returned';
      const method = dto.method ?? 'card';
      const description = [dto.action === 'hold' ? 'Damage deposit received' : 'Damage deposit returned', METHOD_LABELS[method], note]
        .filter(Boolean).join(' · ');
      await this.post(folio, { kind, amountCents: dto.amountCents, vatCents: 0, levyCents: 0 }, { description, method });
    }
    return this.view(reservationId);
  }

  async commission(reservationId: string, dto: CommissionDto) {
    this.require(MONEY_OWNERS, 'Only an owner or manager can record channel commission.');
    const { stay, folio } = await this.open(reservationId);
    if (stay.status === 'enquiry') throw new BadRequestException('An enquiry has no commission.');
    await this.post(folio, { kind: 'ota_commission', amountCents: dto.amountCents, vatCents: 0, levyCents: 0 },
      { description: ['Channel commission', dto.note?.trim()].filter(Boolean).join(' · '), externalRef: dto.reference?.trim() || null });
    return this.view(reservationId);
  }

  async reverse(postingId: string, dto: ReverseDto) {
    this.require(MONEY_OWNERS, 'Only an owner or manager can reverse a posting.');
    const [orig] = await this.q(
      `SELECT fp.id, fp.kind, fp.description, fp.amount_cents AS "amountCents", fp.vat_cents AS "vatCents",
              fp.levy_cents AS "levyCents", fp.method, f.reservation_id AS "reservationId",
              EXISTS (SELECT 1 FROM folio_postings x WHERE x.reverses_id = fp.id) AS reversed
         FROM folio_postings fp JOIN folios f ON f.id = fp.folio_id WHERE fp.id = $1`,
      [postingId],
    );
    if (!orig) throw new NotFoundException('Posting not found');
    if (orig.kind === 'reversal') throw new BadRequestException('A reversal cannot itself be reversed; post the charge or payment again.');
    const { folio } = await this.open(orig.reservationId);
    // Checked again under the folio lock, so two clicks reverse once.
    const [again] = await this.q(`SELECT 1 FROM folio_postings WHERE reverses_id = $1`, [postingId]);
    if (orig.reversed || again) throw new BadRequestException('That posting has already been reversed.');
    const amounts: PostingAmounts = {
      kind: orig.kind, amountCents: Number(orig.amountCents), vatCents: Number(orig.vatCents), levyCents: Number(orig.levyCents),
    };
    if (amounts.amountCents === 0) throw new BadRequestException('Nothing was charged for that night.');
    await this.post(folio, amounts, {
      description: `Reversal of ${orig.description} · ${dto.reason.trim()}`, method: orig.method, reversesId: orig.id,
    });
    return this.view(orig.reservationId);
  }

  // ---- money moved through the card gateway (PaymentsService only) ----

  /**
   * Posts money the gateway has moved: a sale or capture coming in, a refund
   * going out, as a payment or (for a damage hold) a deposit. No role check:
   * the caller has already decided who may ask, and a webhook has no user.
   * The folio's own rules still apply (a refund only out of credit).
   */
  async gatewayMovement(
    reservationId: string,
    m: { kind: 'payment' | 'refund' | 'deposit_held' | 'deposit_returned'; amountCents: number; description: string; externalRef: string | null },
  ): Promise<string> {
    const { folio } = await this.open(reservationId);
    // Money the gateway has moved is posted even on a settled folio (a late
    // refund confirmation, say): the folio reopens rather than lose the truth.
    return this.post(folio, { kind: m.kind, amountCents: m.amountCents, vatCents: 0, levyCents: 0 },
      { description: m.description, method: 'card', externalRef: m.externalRef, reopen: true });
  }

  /**
   * What a card refund may give back right now: the folio's credit and the
   * deposit held. Opens and locks the folio, so a refund checked here cannot
   * race another posting before it is written.
   */
  async refundRoom(reservationId: string): Promise<{ creditCents: number; depositHeldCents: number }> {
    const { folio } = await this.open(reservationId);
    const state = await this.ledger.stateOf(ref(folio.id));
    return { creditCents: Math.max(0, -balanceOf(state)), depositHeldCents: state.depositHeld };
  }

  /** What the guest still owes on the whole stay: nights to come plus the balance now. */
  async outstanding(reservationId: string): Promise<number> {
    const v = await this.view(reservationId);
    return v.toComeCents + v.totals.balanceCents;
  }

  /**
   * Charges every slept night not yet charged. The nightly job calls this for
   * each stay revenue_recognition_due() names; the front desk can run it too.
   * Safe to repeat: a night is charged once (and a unique index says so).
   */
  async postDueNights(reservationId: string, now = new Date(), o: { allNights?: boolean } = {}): Promise<{ posted: number }> {
    const { stay, folio } = await this.open(reservationId);
    if (!IN_HOUSE_OR_DONE.includes(stay.status)) return { posted: 0 };
    const today = todayIn(stay.timezone, now);
    const done = new Set(
      (await this.q<{ d: string }>(
        `SELECT to_char(night_date, 'YYYY-MM-DD') AS d FROM folio_postings WHERE folio_id = $1 AND kind = 'room_night'`, [folio.id],
      )).map((r) => r.d),
    );
    let posted = 0;
    // At check-out every night of the stay is charged, including any the guest
    // leaves early (shorten the stay first to give those back).
    const due = o.allNights ? this.schedule(stay).filter((n) => n.date < stay.checkOut) : nightsDue(this.schedule(stay), today, stay.checkOut);
    for (const n of due) {
      if (done.has(n.date)) continue;
      await this.post(folio, { kind: 'room_night', amountCents: n.amountCents, vatCents: n.vatCents, levyCents: n.levyCents },
        { description: `Night of ${formatDate(n.date)} · ${stay.roomName}`, nightDate: n.date });
      posted++;
    }
    return { posted };
  }

  // ---- internals ----

  private schedule(stay: StayRow) {
    return nightCharges({
      checkIn: stay.checkIn, checkOut: stay.checkOut, totalCents: Number(stay.totalCents), quote: stay.quote,
      tourismLevyBps: stay.levyBps,
    });
  }

  private async post(
    folio: FolioRow, amounts: PostingAmounts,
    meta: { description: string; nightDate?: string; method?: string | null; externalRef?: string | null; reversesId?: string; reopen?: boolean },
  ) {
    if (folio.status === 'settled') {
      if (!meta.reopen) throw new BadRequestException('This folio is settled and its invoice issued. An owner or manager can reopen it.');
      await this.q(`UPDATE folios SET status = 'open', settled_at = NULL WHERE id = $1`, [folio.id]);
      folio.status = 'open';
    }
    const state = await this.ledger.stateOf(ref(folio.id));
    const problems = postingProblems(state, amounts, !!meta.reversesId);
    if (problems.length) throw new BadRequestException(problems);
    const base: Line[] = meta.reversesId ? reverseLines(postingLines(amounts)) : postingLines(amounts);
    const { lines } = transaction(state, base);
    const txn = randomUUID();
    await this.ledger.write(txn, lines, { memo: meta.description, entityRef: ref(folio.id) });
    const [row] = await this.q(
      `INSERT INTO folio_postings (vendor_id, folio_id, kind, description, night_date, amount_cents, vat_cents, levy_cents,
                                   method, external_ref, reverses_id, ledger_transaction_id, actor_user_id)
       VALUES ($1, $2, $3, $4, $5::date, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
      [this.vendor(), folio.id, meta.reversesId ? 'reversal' : amounts.kind, meta.description, meta.nightDate ?? null,
        amounts.amountCents, amounts.vatCents, amounts.levyCents, meta.method ?? null, meta.externalRef ?? null,
        meta.reversesId ?? null, txn, this.tenant.get()?.userId ?? null],
    );
    await this.q(`UPDATE folios SET updated_at = now() WHERE id = $1`, [folio.id]);
    return row.id as string;
  }

  /** The stay and its folio, created on first use and locked for this transaction. */
  async open(reservationId: string): Promise<{ stay: StayRow; folio: FolioRow }> {
    const stay = await this.stay(reservationId);
    await this.q(
      `INSERT INTO folios (vendor_id, property_id, reservation_id) VALUES ($1, $2, $3)
       ON CONFLICT (reservation_id) DO NOTHING`,
      [this.vendor(), stay.propertyId, stay.id],
    );
    const [folio] = await this.q<FolioRow>(
      `SELECT id, status, currency FROM folios WHERE reservation_id = $1 FOR UPDATE`, [reservationId],
    );
    if (!folio) throw new NotFoundException('Reservation not found');
    return { stay, folio };
  }

  async stay(reservationId: string): Promise<StayRow> {
    const [row] = await this.q<StayRow>(
      `SELECT r.id, r.reference, r.status, r.property_id AS "propertyId",
              to_char(r.check_in, 'YYYY-MM-DD') AS "checkIn", to_char(r.check_out, 'YYYY-MM-DD') AS "checkOut",
              r.total_cents AS "totalCents", r.quote, r.guest_name AS "guestName", rm.name AS "roomName",
              p.timezone, p.tourism_levy_bps AS "levyBps"
         FROM reservations r JOIN rooms rm ON rm.id = r.room_id JOIN properties p ON p.id = r.property_id
        WHERE r.id = $1`,
      [reservationId],
    );
    if (!row) throw new NotFoundException('Reservation not found');
    return { ...row, levyBps: Number(row.levyBps ?? 0) };
  }

  async postings(folioId: string): Promise<PostingRow[]> {
    return this.q<PostingRow>(
      `SELECT fp.id, fp.kind, fp.description, to_char(fp.night_date, 'YYYY-MM-DD') AS "nightDate",
              fp.amount_cents AS "amountCents", fp.vat_cents AS "vatCents", fp.levy_cents AS "levyCents",
              fp.method, fp.external_ref AS "externalRef", fp.reverses_id AS "reversesId",
              rv.id AS "reversedById", o.kind AS "originalKind", fp.ledger_transaction_id AS "ledgerTransactionId",
              fp.posted_at AS "postedAt", u.name AS actor
         FROM folio_postings fp
         LEFT JOIN folio_postings rv ON rv.reverses_id = fp.id
         LEFT JOIN folio_postings o ON o.id = fp.reverses_id
         LEFT JOIN users u ON u.id = fp.actor_user_id
        WHERE fp.folio_id = $1
        ORDER BY fp.posted_at, fp.created_at, fp.id`,
      [folioId],
    );
  }

  private require(roles: string[], message: string) {
    const mine = this.tenant.get()?.roles ?? [];
    if (!mine.some((r) => roles.includes(r))) throw new ForbiddenException(message);
  }

  private vendor(): string {
    const v = this.tenant.vendorId;
    if (!v) throw new BadRequestException('Sign in to a property to manage its folios.');
    return v;
  }
}

type SummaryRow = { kind: PostingKind; originalKind: OriginalKind | null; amountCents: string | number };

/** A posting's effect on the guest's balance and on the deposit held; a reversal undoes its original's. */
function effectOf(p: SummaryRow): { guest: number; deposit: number } {
  const a = Number(p.amountCents);
  if (p.kind === 'reversal') {
    const k = p.originalKind!;
    return { guest: -guestEffect(k, a), deposit: -depositEffect(k, a) };
  }
  return { guest: guestEffect(p.kind, a), deposit: depositEffect(p.kind, a) };
}

/** The folio's totals from its postings alone (the ledger is checked against these). */
export function summarise(postings: SummaryRow[]) {
  let chargesCents = 0, paymentsCents = 0, refundsCents = 0, balanceCents = 0, depositHeldCents = 0, commissionCents = 0;
  for (const p of postings) {
    const e = effectOf(p);
    balanceCents += e.guest;
    depositHeldCents += e.deposit;
    const k = p.kind === 'reversal' ? p.originalKind! : p.kind;
    const sign = p.kind === 'reversal' ? -1 : 1;
    const a = Number(p.amountCents) * sign;
    if (k === 'room_night' || k === 'room_charge' || k === 'extra') chargesCents += a;
    if (k === 'payment') paymentsCents += a;
    if (k === 'refund') refundsCents += a;
    if (k === 'ota_commission') commissionCents += a;
  }
  return { chargesCents, paymentsCents, refundsCents, balanceCents, depositHeldCents, commissionCents };
}

export type FolioView = Awaited<ReturnType<FolioService['view']>>;
