import { BadRequestException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { TenantContextService } from '@common/tenancy/tenant-context.service';
import { rowsOf } from '@common/database/rows';
import { emailBrandForVendor } from '@common/email/email-brand';
import { CHANNEL_PROVIDERS, Channel, ChannelProvider } from '@providers/notification/notification-provider.interface';
import { todayIn } from '../rates/rates.service';
import { nightsBetween } from '../rates/quote.engine';
import { FolioRow, FolioService, MONEY_OWNERS, PostingRow, StayRow, summarise } from '../ledger/folio.service';
import { ReservationsService } from '../reservations/reservations.service';
import { PaymentsService } from '../payments/payments.service';
import { StatusDto } from '../reservations/reservations.dto';
import {
  addressLines, defaultPrefix, DocPosting, documentNumber, DocumentKind, documentTitle, invoiceContent, isVatNumber,
  needsRecipientAddress, RECEIPT_KINDS, RECEIPT_TITLES, receiptNumber, sameContent, settleProblems,
} from './invoice.rules';
import {
  DocumentBrand, InvoiceDocument, invoiceText, ReceiptDocument, receiptText, renderInvoice, renderReceipt, Supplier,
} from './document.render';
import { CheckoutDto, InvoiceToDto, ReopenDto, SendDocumentDto, SettleDto } from './billing.dto';

const METHOD_LABELS: Record<string, string> = { cash: 'Cash', eft: 'EFT', card: 'Card', ota: 'Paid via channel', other: 'Other' };
const R = (c: number) => `R${(c / 100).toFixed(2)}`;

interface PropertyRow {
  name: string; legalName: string | null; vatNumber: string | null; registrationNumber: string | null; invoicePrefix: string | null;
  address: Record<string, string> | null; email: string | null; phone: string | null;
}
interface InvoiceRow {
  id: string; kind: DocumentKind; number: string; creditsId: string | null; issuedOn: string; document: InvoiceDocument;
  totalCents: string; folioId: string; reservationId: string; createdAt: string; creditedById: string | null;
}

/**
 * Checkout and its paperwork. Checking out charges every night of the stay,
 * takes what is still owed, deals with the damage deposit and card holds,
 * marks the guest departed and settles the folio, which issues the tax
 * invoice. All of it is one request transaction: if the guest cannot leave
 * square, nothing has happened (bar a card hold already released at the
 * gateway, which is why that comes after every refusal).
 *
 * A settled folio takes no more postings; reopening it (owner or manager)
 * lets corrections in, and settling again cancels the old invoice with a
 * credit note and issues a new one, but only if what it says has changed.
 */
@Injectable()
export class BillingService {
  private readonly log = new Logger('Billing');

  constructor(
    private readonly tenant: TenantContextService,
    private readonly folios: FolioService,
    private readonly reservations: ReservationsService,
    private readonly payments: PaymentsService,
    @Optional() @Inject(CHANNEL_PROVIDERS) private readonly channels?: Map<Channel, ChannelProvider>,
  ) {}

  private q<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.tenant.getManager().query(sql, params).then(rowsOf<T>);
  }

  // ---- checkout ----

  /** What checking out now would do, for the desk to see before it does it. */
  async checkoutPreview(reservationId: string) {
    const stay = await this.folios.stay(reservationId);
    const view = await this.folios.view(reservationId);
    const today = todayIn(stay.timezone);
    const toCharge = view.nights.filter((n) => !n.posted);
    const nightsToChargeCents = toCharge.reduce((s, n) => s + n.amountCents, 0);
    const balanceCents = view.totals.balanceCents + nightsToChargeCents;
    const pay = await this.payments.list(reservationId);
    const property = await this.property(stay.propertyId);
    const guest = await this.guestContact(reservationId);
    return {
      reservation: view.reservation,
      today,
      canCheckOut: stay.status === 'checked_in',
      nightsToCharge: toCharge.length,
      nightsToChargeCents,
      // Nights the guest will not sleep but has booked: charged unless the stay is shortened first.
      earlyNights: stay.status === 'checked_in' && today < stay.checkOut ? nightsBetween(today, stay.checkOut) : 0,
      chargesCents: view.totals.chargesCents + nightsToChargeCents,
      balanceCents,
      depositHeldCents: view.totals.depositHeldCents,
      cardHolds: pay.payments.filter((p) => p.status === 'authorized')
        .map((p) => ({ id: p.id, purpose: p.purpose, label: p.purposeLabel, amountCents: p.amountCents })),
      openLinks: pay.payments.filter((p) => !!p.payUrl).map((p) => ({ id: p.id, label: p.purposeLabel, amountCents: p.amountCents })),
      guestEmail: guest.email,
      vatRegistered: !!property.vatNumber,
      fullTaxInvoice: !!property.vatNumber && needsRecipientAddress(view.totals.chargesCents + nightsToChargeCents),
      folioStatus: view.folio?.status ?? 'open',
    };
  }

  async checkout(reservationId: string, dto: CheckoutDto) {
    const before = await this.folios.stay(reservationId);
    if (before.status === 'checked_out') throw new BadRequestException('This guest has already checked out. Settle the folio instead.');
    if (before.status !== 'checked_in') throw new BadRequestException('Only a guest who is in house can be checked out.');
    if (dto.leaveBalanceOpen) this.require(MONEY_OWNERS, 'Only an owner or manager can let a guest leave owing.');
    if (dto.invoiceTo?.vatNumber && !isVatNumber(dto.invoiceTo.vatNumber)) {
      throw new BadRequestException("The company's VAT number should be 10 digits starting with 4.");
    }

    // Lock first: a payment arriving by webhook waits for this checkout, not the other way about.
    await this.folios.open(reservationId);
    await this.folios.postDueNights(reservationId, new Date(), { allNights: true });
    if (dto.payment) await this.folios.payment(reservationId, dto.payment);
    if (dto.deposit) await this.folios.deposit(reservationId, { ...dto.deposit });

    const v = await this.folios.view(reservationId);
    if (v.totals.balanceCents > 0 && !dto.leaveBalanceOpen) {
      throw new BadRequestException(
        `The guest still owes ${R(v.totals.balanceCents)}. Take payment to check out, or an owner or manager can let them leave with the balance open.`,
      );
    }

    // Everything that can refuse has done so; now the gateway, which cannot be rolled back.
    const warnings: string[] = [];
    const pay = await this.payments.list(reservationId);
    for (const p of pay.payments) {
      try {
        if (p.payUrl) await this.payments.cancel(p.id);
        else if (p.status === 'authorized' && dto.releaseCardHolds !== false) {
          const out: any = await this.payments.release(p.id);
          if (out?.outcome === 'failed') warnings.push(`The ${p.purposeLabel.toLowerCase()} of ${R(p.amountCents)} is still held on the card: ${out.message}`);
        }
      } catch (e: any) {
        warnings.push(`${p.purposeLabel}: ${e?.response?.message ?? e?.message ?? 'could not be closed'}`);
      }
    }

    const status = await this.reservations.setStatus(reservationId, { to: 'checked_out' } as StatusDto);
    warnings.push(...(status.warnings ?? []));
    const settled = await this.settleInside(reservationId, dto);
    return { ...settled, warnings: [...warnings, ...settled.warnings] };
  }

  /** Settle a departed (or cancelled, or no-show) stay whose folio is square: issue its invoice and close it. */
  async settle(reservationId: string, dto: SettleDto) {
    const r = await this.settleInside(reservationId, dto);
    if (!r.settled) throw new BadRequestException(r.problems);
    return r;
  }

  async reopen(reservationId: string, dto: ReopenDto) {
    this.require(MONEY_OWNERS, 'Only an owner or manager can reopen a settled folio.');
    const { folio } = await this.folios.open(reservationId);
    if (folio.status !== 'settled') throw new BadRequestException('This folio is open already.');
    await this.q(`UPDATE folios SET status = 'open', settled_at = NULL, updated_at = now() WHERE id = $1`, [folio.id]);
    await this.q(
      `INSERT INTO reservation_events (vendor_id, reservation_id, kind, from_status, to_status, actor_user_id, note)
       SELECT vendor_id, id, 'change', status, status, $2, $3 FROM reservations WHERE id = $1`,
      [reservationId, this.tenant.get()?.userId ?? null, `Folio reopened: ${dto.reason.trim()}`],
    );
    return this.folios.view(reservationId);
  }

  private async settleInside(reservationId: string, dto: SettleDto) {
    if (dto.invoiceTo?.vatNumber && !isVatNumber(dto.invoiceTo.vatNumber)) {
      throw new BadRequestException("The company's VAT number should be 10 digits starting with 4.");
    }
    const { stay, folio } = await this.folios.open(reservationId);
    const v = await this.folios.view(reservationId);
    const problems = folio.status === 'settled' ? [] : settleProblems({
      status: stay.status, balanceCents: v.totals.balanceCents, depositHeldCents: v.totals.depositHeldCents,
    });
    if (problems.length) {
      return { settled: false, problems, invoice: null, creditNote: null, emailed: null, warnings: [] as string[], folio: v };
    }
    const issued = await this.issue(stay, folio, dto.invoiceTo);
    if (folio.status !== 'settled') {
      await this.q(`UPDATE folios SET status = 'settled', settled_at = now(), updated_at = now() WHERE id = $1`, [folio.id]);
    }
    const warnings: string[] = [];
    let emailed: { to: string; accepted: boolean; error: string | null } | null = null;
    if (issued.invoice && issued.fresh) {
      const to = dto.emailTo ?? (await this.guestContact(reservationId)).email;
      if (dto.email !== false && to) {
        emailed = await this.sendInvoice(issued.invoice, to);
        if (!emailed.accepted) warnings.push(`The invoice was issued but not emailed to ${to}: ${emailed.error}. Send it again from the folio.`);
      }
    }
    return {
      settled: true, problems: [] as string[], invoice: issued.invoice && this.summary(issued.invoice),
      creditNote: issued.creditNote && this.summary(issued.creditNote), emailed, warnings, folio: await this.folios.view(reservationId),
    };
  }

  /**
   * The folio's invoice as it stands. Reuses the current one when nothing on
   * it would change; otherwise cancels it with a credit note and issues anew.
   * Runs under the folio lock (callers open() first), so two settles issue once.
   */
  private async issue(stay: StayRow, folio: FolioRow, invoiceTo?: InvoiceToDto) {
    const postings = (await this.folios.postings(folio.id)).map(toDoc);
    const content = invoiceContent(postings, { roomName: stay.roomName });
    const [current] = await this.q<InvoiceRow>(
      `${INVOICE_SELECT} WHERE i.folio_id = $1 AND i.kind = 'invoice' AND cn.id IS NULL ORDER BY i.created_at DESC LIMIT 1`, [folio.id],
    );
    const recipient = invoiceTo
      ? { name: invoiceTo.name.trim(), address: invoiceTo.address?.trim() || null, vatNumber: invoiceTo.vatNumber?.replace(/\s+/g, '') || null }
      : current?.document.recipient ?? { name: stay.guestName, address: null, vatNumber: null };
    if (current && sameContent(current.document, content) && JSON.stringify(current.document.recipient) === JSON.stringify(recipient)) {
      return { invoice: current, creditNote: null as InvoiceRow | null, fresh: false };
    }
    const property = await this.property(stay.propertyId);
    const prefix = property.invoicePrefix || defaultPrefix(property.name);
    const issuedOn = todayIn(stay.timezone);
    let creditNote: InvoiceRow | null = null;
    if (current) {
      const seq = await this.nextSeq(stay.propertyId, 'credit_note');
      const number = documentNumber(prefix, 'credit_note', seq);
      const doc: InvoiceDocument = {
        ...current.document, kind: 'credit_note', title: documentTitle('credit_note', current.document.supplier.vatNumber),
        number, issuedOn, creditsNumber: current.number, payments: [], paidCents: 0, balanceCents: 0,
      };
      creditNote = await this.insert(stay, folio, 'credit_note', seq, doc, current.id);
    }
    if (!content.lines.length) return { invoice: null, creditNote, fresh: false };
    const seq = await this.nextSeq(stay.propertyId, 'invoice');
    const doc: InvoiceDocument = {
      kind: 'invoice', title: documentTitle('invoice', property.vatNumber), number: documentNumber(prefix, 'invoice', seq), issuedOn,
      supplier: this.supplier(property), recipient,
      stay: { reference: stay.reference, roomName: stay.roomName, checkIn: stay.checkIn, checkOut: stay.checkOut },
      ...content,
    };
    return { invoice: await this.insert(stay, folio, 'invoice', seq, doc, null), creditNote, fresh: true };
  }

  private async nextSeq(propertyId: string, kind: DocumentKind): Promise<number> {
    const [row] = await this.q<{ seq: number }>(
      `INSERT INTO invoice_sequences (vendor_id, property_id, kind, last_seq) VALUES ($1, $2, $3, 1)
       ON CONFLICT (property_id, kind) DO UPDATE SET last_seq = invoice_sequences.last_seq + 1
       RETURNING last_seq AS seq`,
      [this.vendor(), propertyId, kind],
    );
    return Number(row.seq);
  }

  private async insert(stay: StayRow, folio: FolioRow, kind: DocumentKind, seq: number, doc: InvoiceDocument, creditsId: string | null) {
    const [row] = await this.q<{ id: string }>(
      `INSERT INTO invoices (vendor_id, property_id, folio_id, reservation_id, kind, seq, number, credits_id, issued_on, document,
                             total_cents, vat_cents, levy_cents, actor_user_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::date, $10::jsonb, $11, $12, $13, $14) RETURNING id`,
      [this.vendor(), stay.propertyId, folio.id, stay.id, kind, seq, doc.number, creditsId, doc.issuedOn, JSON.stringify(doc),
        doc.totals.totalCents, doc.totals.vatCents, doc.totals.levyCents, this.tenant.get()?.userId ?? null],
    );
    return this.invoiceRow(row.id);
  }

  // ---- documents ----

  async invoices(reservationId: string) {
    await this.folios.stay(reservationId); // 404 for another vendor's booking
    // A credit note and the invoice replacing it share a transaction, so a created_at: the credit note reads first.
    const rows = await this.q<InvoiceRow>(`${INVOICE_SELECT} WHERE i.reservation_id = $1
        ORDER BY i.created_at, CASE i.kind WHEN 'credit_note' THEN 0 ELSE 1 END, i.seq`, [reservationId]);
    const sent = rows.length
      ? await this.q(
        `SELECT invoice_id AS "invoiceId", recipient, accepted, error, created_at AS "at" FROM document_deliveries
          WHERE invoice_id = ANY($1::uuid[]) ORDER BY created_at`, [rows.map((r) => r.id)],
      )
      : [];
    return rows.map((r) => ({ ...this.summary(r), deliveries: sent.filter((d: any) => d.invoiceId === r.id) }));
  }

  async invoice(id: string) {
    const row = await this.invoiceRow(id);
    return { invoice: this.summary(row), document: row.document, html: renderInvoice(row.document, await this.brand()) };
  }

  async emailInvoice(id: string, dto: SendDocumentDto) {
    const row = await this.invoiceRow(id);
    const to = dto.to ?? (await this.guestContact(row.reservationId)).email;
    if (!to) throw new BadRequestException('There is no email address on this booking. Give one to send it to.');
    return this.sendInvoice(row, to);
  }

  async receipt(postingId: string) {
    const r = await this.receiptDoc(postingId);
    return { receipt: { postingId, number: r.doc.number, title: r.doc.title, amountCents: r.doc.amountCents }, document: r.doc,
      html: renderReceipt(r.doc, await this.brand()) };
  }

  async emailReceipt(postingId: string, dto: SendDocumentDto) {
    const r = await this.receiptDoc(postingId);
    const to = dto.to ?? (await this.guestContact(r.reservationId)).email;
    if (!to) throw new BadRequestException('There is no email address on this booking. Give one to send it to.');
    const html = renderReceipt(r.doc, await this.brand());
    return this.deliver({ postingId }, to, `${r.doc.title} ${r.doc.number} · ${r.doc.supplier.tradingName}`, html, receiptText(r.doc), r.replyTo);
  }

  private async receiptDoc(postingId: string) {
    const [p] = await this.q<{ folioId: string; reservationId: string }>(
      `SELECT fp.folio_id AS "folioId", f.reservation_id AS "reservationId" FROM folio_postings fp JOIN folios f ON f.id = fp.folio_id
        WHERE fp.id = $1`, [postingId],
    );
    if (!p) throw new NotFoundException('Posting not found');
    const stay = await this.folios.stay(p.reservationId);
    const all = await this.folios.postings(p.folioId);
    const at = all.findIndex((x) => x.id === postingId);
    const posting = all[at];
    if (!RECEIPT_KINDS.includes(posting.kind)) throw new BadRequestException('Only money received or paid back has a receipt.');
    const ordinal = all.filter((x, i) => i <= at && RECEIPT_KINDS.includes(x.kind)).length;
    const upTo = summarise(all.slice(0, at + 1));
    const property = await this.property(stay.propertyId);
    const doc: ReceiptDocument = {
      title: RECEIPT_TITLES[posting.kind]!, number: receiptNumber(stay.reference, ordinal),
      issuedOn: todayIn(stay.timezone, new Date(posting.postedAt)), supplier: this.supplier(property),
      recipient: { name: stay.guestName },
      stay: { reference: stay.reference, roomName: stay.roomName, checkIn: stay.checkIn, checkOut: stay.checkOut },
      description: posting.description, method: posting.method ? METHOD_LABELS[posting.method] ?? posting.method : null,
      externalRef: posting.externalRef, amountCents: Number(posting.amountCents),
      balanceAfterCents: upTo.balanceCents, depositHeldAfterCents: upTo.depositHeldCents,
    };
    return { doc, reservationId: p.reservationId, replyTo: property.email };
  }

  private async sendInvoice(row: InvoiceRow, to: string) {
    const d = row.document;
    const property = await this.q<{ email: string | null }>(`SELECT p.email FROM invoices i JOIN properties p ON p.id = i.property_id WHERE i.id = $1`, [row.id]);
    const subject = d.kind === 'invoice'
      ? `Your ${d.title.toLowerCase()} from ${d.supplier.tradingName} (${d.number})`
      : `${d.title} ${d.number} from ${d.supplier.tradingName}`;
    return this.deliver({ invoiceId: row.id }, to, subject, renderInvoice(d, await this.brand()), invoiceText(d), property[0]?.email ?? null);
  }

  /**
   * Hands a document to the email channel and records the answer either way.
   * A failed send never undoes the checkout: the invoice stands, and the
   * desk can send it again.
   */
  private async deliver(target: { invoiceId?: string; postingId?: string }, to: string, subject: string, html: string, text: string, replyTo: string | null) {
    const email = this.channels?.get('email');
    let accepted = false;
    let error: string | null = null;
    if (!email) error = 'no email channel is configured';
    else {
      try {
        const r = await email.send({ to, subject, body: text, html, ...(replyTo ? { replyTo: { email: replyTo } } : {}) });
        accepted = r.ok && !(r.rejected ?? []).length;
        if (!accepted) error = r.error ?? 'the mail server refused it';
      } catch (e: any) {
        error = String(e?.message ?? e);
        this.log.warn(`document email to ${to} failed: ${error}`);
      }
    }
    await this.q(
      `INSERT INTO document_deliveries (vendor_id, invoice_id, posting_id, recipient, accepted, error, actor_user_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [this.vendor(), target.invoiceId ?? null, target.postingId ?? null, to, accepted, error, this.tenant.get()?.userId ?? null],
    );
    return { to, accepted, error };
  }

  // ---- internals ----

  private summary(r: InvoiceRow) {
    return {
      id: r.id, kind: r.kind, title: r.document.title, number: r.number, issuedOn: r.issuedOn, totalCents: Number(r.totalCents),
      vatCents: r.document.totals.vatCents, levyCents: r.document.totals.levyCents, recipient: r.document.recipient.name,
      creditsNumber: r.document.creditsNumber ?? null, cancelled: !!r.creditedById, createdAt: r.createdAt,
    };
  }

  private async invoiceRow(id: string): Promise<InvoiceRow> {
    const [row] = await this.q<InvoiceRow>(`${INVOICE_SELECT} WHERE i.id = $1`, [id]);
    if (!row) throw new NotFoundException('Invoice not found');
    return { ...row, document: typeof row.document === 'string' ? JSON.parse(row.document) : row.document };
  }

  private async property(id: string): Promise<PropertyRow> {
    const [p] = await this.q<PropertyRow>(
      `SELECT name, legal_name AS "legalName", vat_number AS "vatNumber", registration_number AS "registrationNumber",
              invoice_prefix AS "invoicePrefix", address, email, phone FROM properties WHERE id = $1`, [id],
    );
    if (!p) throw new NotFoundException('Property not found');
    return p;
  }

  private supplier(p: PropertyRow): Supplier {
    return {
      tradingName: p.name, legalName: p.legalName, vatNumber: p.vatNumber, registrationNumber: p.registrationNumber,
      address: addressLines(p.address), email: p.email, phone: p.phone,
    };
  }

  private async guestContact(reservationId: string): Promise<{ email: string | null }> {
    const [r] = await this.q<{ email: string | null }>(
      `SELECT COALESCE(NULLIF(r.guest_email, ''), g.email) AS email FROM reservations r LEFT JOIN guests g ON g.id = r.guest_id WHERE r.id = $1`,
      [reservationId],
    );
    return { email: r?.email ?? null };
  }

  private async brand(): Promise<DocumentBrand> {
    const b = await emailBrandForVendor(this.tenant.getManager(), this.tenant.vendorId);
    return { brandColor: b.brandColor };
  }

  private require(roles: string[], message: string) {
    const mine = this.tenant.get()?.roles ?? [];
    if (!mine.some((r) => roles.includes(r))) throw new ForbiddenException(message);
  }

  private vendor(): string {
    const v = this.tenant.vendorId;
    if (!v) throw new BadRequestException('Sign in to a property first.');
    return v;
  }
}

const INVOICE_SELECT = `
  SELECT i.id, i.kind, i.number, i.credits_id AS "creditsId", to_char(i.issued_on, 'YYYY-MM-DD') AS "issuedOn", i.document,
         i.total_cents AS "totalCents", i.folio_id AS "folioId", i.reservation_id AS "reservationId", i.created_at AS "createdAt",
         cn.id AS "creditedById"
    FROM invoices i LEFT JOIN invoices cn ON cn.credits_id = i.id`;

export function toDoc(p: PostingRow): DocPosting {
  return {
    id: p.id, kind: p.kind, originalKind: p.originalKind, description: p.description, nightDate: p.nightDate,
    amountCents: Number(p.amountCents), vatCents: Number(p.vatCents), levyCents: Number(p.levyCents), method: p.method,
    externalRef: p.externalRef, reversesId: p.reversesId, reversed: !!p.reversedById,
    postedAt: typeof p.postedAt === 'string' ? p.postedAt : new Date(p.postedAt as any).toISOString(),
  };
}

