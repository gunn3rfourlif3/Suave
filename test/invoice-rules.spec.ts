import {
  addressLines, defaultPrefix, DocPosting, documentNumber, documentTitle, invoiceContent, isVatNumber, needsRecipientAddress,
  nightsDetail, RECEIPT_KINDS, receiptNumber, sameContent, settleProblems, zar,
} from '../src/modules/billing/invoice.rules';
import { esc, InvoiceDocument, invoiceText, renderInvoice, renderReceipt, ReceiptDocument } from '../src/modules/billing/document.render';
import { summarise } from '../src/modules/ledger/folio.service';
import * as webBilling from '../web/lib/billing';
import { guestEffect, OriginalKind } from '../src/modules/ledger/folio.engine';
import { vatInside } from '../src/modules/rates/quote.engine';

let n = 0;
const P = (o: Partial<DocPosting> & Pick<DocPosting, 'kind' | 'amountCents'>): DocPosting => ({
  id: `p${++n}`, originalKind: null, description: o.kind, nightDate: null, vatCents: 0, levyCents: 0, method: null,
  externalRef: null, reversesId: null, reversed: false, postedAt: '2026-11-21T08:00:00.000Z', ...o,
});
/** A night as the folio engine posts it: VAT inside the accommodation, levy on top of its ex-VAT amount. */
const night = (date: string, accommodation: number, levyBps = 100) => {
  const vat = vatInside(accommodation);
  const levy = Math.round(((accommodation - vat) * levyBps) / 10_000);
  return P({ kind: 'room_night', nightDate: date, amountCents: accommodation + levy, vatCents: vat, levyCents: levy });
};

describe('invoice content', () => {
  it('folds the nights into one accommodation line and puts the levy on its own line without VAT', () => {
    const c = invoiceContent([night('2026-11-18', 250_000), night('2026-11-19', 250_000), night('2026-11-20', 300_000)], { roomName: 'Protea' });
    expect(c.lines.map((l) => [l.kind, l.description, l.quantity])).toEqual([
      ['accommodation', 'Accommodation · Protea', 3], ['levy', 'Tourism levy', 1],
    ]);
    expect(c.lines[0].detail).toBe('3 nights, 18 November 2026 to 21 November 2026');
    expect(c.lines[0].inclCents).toBe(800_000);
    expect(c.lines[0].vatCents).toBe(vatInside(250_000) * 2 + vatInside(300_000));
    expect(c.lines[1].vatCents).toBe(0);
    expect(c.totals.totalCents).toBe(c.lines[0].inclCents + c.lines[1].inclCents);
    expect(c.totals.exclCents + c.totals.vatCents + c.totals.levyCents).toBe(c.totals.totalCents);
  });

  it('leaves a reversed charge and its reversal off, and keeps hand charges as their own lines', () => {
    const wine = P({ kind: 'extra', description: 'Wine · Kanonkop', amountCents: 69_000, vatCents: vatInside(69_000), reversed: true });
    const undo = P({ kind: 'reversal', originalKind: 'extra', reversesId: wine.id, amountCents: 69_000, vatCents: vatInside(69_000) });
    const spa = P({ kind: 'extra', description: 'Massage × 2', amountCents: 180_000, vatCents: vatInside(180_000) });
    const late = P({ kind: 'room_charge', description: 'Late check-out', amountCents: 50_500, vatCents: vatInside(50_000), levyCents: 500 });
    const c = invoiceContent([wine, undo, spa, late], { roomName: 'Protea' });
    expect(c.lines.map((l) => l.description)).toEqual(['Massage × 2', 'Late check-out', 'Tourism levy']);
    expect(c.totals.totalCents).toBe(180_000 + 50_500);
    expect(c.totals.levyCents).toBe(500);
  });

  it('counts a kept damage deposit as a supply with VAT, paid from the deposit', () => {
    const kept = P({ kind: 'deposit_forfeited', description: 'Damage deposit kept · broken lamp', amountCents: 40_000, vatCents: vatInside(40_000) });
    const c = invoiceContent([P({ kind: 'deposit_held', amountCents: 200_000 }), kept, P({ kind: 'deposit_returned', amountCents: 160_000 })], { roomName: 'Protea' });
    expect(c.totals).toMatchObject({ totalCents: 40_000, vatCents: vatInside(40_000), levyCents: 0 });
    expect(c.payments).toEqual([expect.objectContaining({ description: 'Paid from the damage deposit', amountCents: 40_000 })]);
    expect(c.balanceCents).toBe(0);
  });

  it('lists payments less refunds, and a bounced payment not at all', () => {
    const eft = P({ kind: 'payment', amountCents: 100_000, description: 'Payment · EFT', reversed: true });
    const bounce = P({ kind: 'reversal', originalKind: 'payment', reversesId: eft.id, amountCents: 100_000 });
    const card = P({ kind: 'payment', amountCents: 300_000, description: 'Payment · Card' });
    const back = P({ kind: 'refund', amountCents: 20_000, description: 'Refund · Card · overpaid' });
    const c = invoiceContent([night('2026-11-20', 280_000, 0), eft, bounce, card, back], { roomName: 'Protea' });
    expect(c.payments.map((p) => p.amountCents)).toEqual([300_000, -20_000]);
    expect(c.paidCents).toBe(280_000);
    expect(c.balanceCents).toBe(0);
    expect(c.lines.some((l) => l.kind === 'levy')).toBe(false);
  });

  it('says nothing was charged for an empty folio', () => {
    const c = invoiceContent([], { roomName: 'Protea' });
    expect(c.lines).toEqual([]);
    expect(c.totals).toEqual({ exclCents: 0, vatCents: 0, levyCents: 0, totalCents: 0 });
  });

  it('agrees with the folio on thousands of random folios: total, VAT, levy and balance to the cent', () => {
    let seed = 42;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed / 2 ** 31; };
    const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)];
    for (let f = 0; f < 3000; f++) {
      const ps: DocPosting[] = [];
      let day = 1;
      for (let k = 0; k < 2 + Math.floor(rnd() * 14); k++) {
        const kind = pick(['room_night', 'room_night', 'room_charge', 'extra', 'payment', 'refund', 'deposit_forfeited', 'reversal'] as const);
        if (kind === 'reversal') {
          const target = ps.filter((p) => p.kind !== 'reversal' && !p.reversed && p.amountCents > 0);
          if (!target.length) continue;
          const t = pick(target);
          t.reversed = true;
          ps.push(P({ kind: 'reversal', originalKind: t.kind as OriginalKind, reversesId: t.id, amountCents: t.amountCents, vatCents: t.vatCents, levyCents: t.levyCents }));
          continue;
        }
        const a = 1 + Math.floor(rnd() * 900_000);
        if (kind === 'room_night') ps.push(night(`2026-12-${String(day++).padStart(2, '0')}`, a, pick([0, 100, 150])));
        else if (kind === 'room_charge') ps.push(P({ kind, amountCents: a + 100, vatCents: vatInside(a), levyCents: 100, description: 'Extra night' }));
        else if (kind === 'extra' || kind === 'deposit_forfeited') ps.push(P({ kind, amountCents: a, vatCents: vatInside(a) }));
        else ps.push(P({ kind, amountCents: a, method: 'card' }));
      }
      const c = invoiceContent(ps, { roomName: 'Protea' });
      const s = summarise(ps);
      const live = ps.filter((p) => p.kind !== 'reversal' && !p.reversed);
      const forfeited = live.filter((p) => p.kind === 'deposit_forfeited').reduce((x, p) => x + p.amountCents, 0);
      expect(c.totals.totalCents).toBe(s.chargesCents + forfeited);
      expect(c.totals.vatCents).toBe(live.filter((p) => ['room_night', 'room_charge', 'extra', 'deposit_forfeited'].includes(p.kind)).reduce((x, p) => x + p.vatCents, 0));
      expect(c.totals.exclCents + c.totals.vatCents + c.totals.levyCents).toBe(c.totals.totalCents);
      expect(c.lines.reduce((x, l) => x + l.inclCents, 0)).toBe(c.totals.totalCents);
      // The paper balance is the folio balance, whatever happened on the way.
      expect(c.balanceCents).toBe(s.balanceCents);
      expect(c.balanceCents).toBe(live.reduce((x, p) => x + guestEffect(p.kind as OriginalKind, p.amountCents), 0));
    }
  });
});

describe('settling, numbering and the supplier', () => {
  it('settles only a departed stay with nothing owed, nothing in credit and no deposit held', () => {
    expect(settleProblems({ status: 'checked_out', balanceCents: 0, depositHeldCents: 0 })).toEqual([]);
    expect(settleProblems({ status: 'no_show', balanceCents: 0, depositHeldCents: 0 })).toEqual([]);
    expect(settleProblems({ status: 'checked_in', balanceCents: 0, depositHeldCents: 0 })).toEqual(['Check the guest out before settling the folio.']);
    expect(settleProblems({ status: 'checked_out', balanceCents: 12_050, depositHeldCents: 0 })[0]).toBe('The guest still owes R 120,50.');
    expect(settleProblems({ status: 'checked_out', balanceCents: -5_000, depositHeldCents: 0 })[0]).toMatch(/in credit: refund it/);
    expect(settleProblems({ status: 'checked_out', balanceCents: 0, depositHeldCents: 200_000 })[0]).toMatch(/deposit of R 2 000,00 is still held/);
  });

  it('numbers documents per kind, padded, from the property initials', () => {
    expect(documentNumber('KH', 'invoice', 42)).toBe('KH-INV-00042');
    expect(documentNumber('KH', 'credit_note', 1)).toBe('KH-CN-00001');
    expect(defaultPrefix('Kloof House')).toBe('KH');
    expect(defaultPrefix('Babylonstoren')).toBe('BA');
    expect(receiptNumber('KH-7QX3M', 3)).toBe('KH-7QX3M-R3');
  });

  it('calls it a tax invoice only for a VAT vendor', () => {
    expect(documentTitle('invoice', '4123456789')).toBe('Tax invoice');
    expect(documentTitle('invoice', null)).toBe('Invoice');
    expect(documentTitle('credit_note', '4123456789')).toBe('Tax credit note');
    expect(isVatNumber('4123456789')).toBe(true);
    expect(isVatNumber('412 345 6789')).toBe(true);
    expect(isVatNumber('5123456789')).toBe(false);
    expect(isVatNumber('412345678')).toBe(false);
  });

  it("the web's receipt kinds match the API's", () => {
    expect([...webBilling.RECEIPT_KINDS]).toEqual(RECEIPT_KINDS);
  });

  it('asks for the recipient address above R5 000', () => {
    expect(needsRecipientAddress(500_000)).toBe(false);
    expect(needsRecipientAddress(500_001)).toBe(true);
  });

  it('formats rand the South African way and addresses as lines', () => {
    expect(zar(123_456_789)).toBe('R 1 234 567,89');
    expect(zar(5)).toBe('R 0,05');
    expect(zar(-20_000)).toBe('−R 200,00');
    expect(addressLines({ line1: '12 Kloof Road', suburb: 'Tamboerskloof', city: 'Cape Town', postalCode: '8001', country: ' ' }))
      .toEqual(['12 Kloof Road', 'Tamboerskloof', 'Cape Town 8001']);
  });

  it('describes nights that are not one run by listing them', () => {
    expect(nightsDetail(['2026-11-20', '2026-11-18'])).toBe('2 nights: 18 November 2026, 20 November 2026');
    expect(nightsDetail(['2026-11-20'])).toBe('1 night, 20 November 2026 to 21 November 2026');
  });

  it('sees two invoices with the same lines and totals as the same', () => {
    const a = invoiceContent([night('2026-11-20', 100_000)], { roomName: 'Protea' });
    const b = invoiceContent([night('2026-11-20', 100_000)], { roomName: 'Protea' });
    const c = invoiceContent([night('2026-11-20', 100_000), P({ kind: 'extra', amountCents: 5_000, vatCents: vatInside(5_000) })], { roomName: 'Protea' });
    expect(sameContent(a, b)).toBe(true);
    expect(sameContent(a, c)).toBe(false);
  });
});

describe('rendering', () => {
  const supplier = {
    tradingName: 'Kloof House', legalName: 'Kloof House (Pty) Ltd', vatNumber: '4123456789', registrationNumber: '2019/123456/07',
    address: ['12 Kloof Road', 'Cape Town 8001'], email: 'stay@kloof.test', phone: '+27215550100',
  };
  const stay = { reference: 'KH-7QX3M', roomName: 'Protea', checkIn: '2026-11-18', checkOut: '2026-11-21' };
  const nights = [night('2026-11-18', 250_000), night('2026-11-19', 250_000), night('2026-11-20', 250_000)];
  const owed = nights.reduce((s, p) => s + p.amountCents, 0);
  const content = invoiceContent([...nights, P({ kind: 'payment', amountCents: owed, description: 'Payment · Card' })], { roomName: 'Protea' });
  const doc: InvoiceDocument = {
    kind: 'invoice', title: 'Tax invoice', number: 'KH-INV-00001', issuedOn: '2026-11-21', supplier,
    recipient: { name: 'Lindiwe <script>alert(1)</script> Dube', address: 'Acme (Pty) Ltd\n1 Long Street', vatNumber: '4987654321' },
    stay, ...content,
  };

  it('renders a tax invoice with the details SARS asks for', () => {
    const html = renderInvoice(doc);
    for (const s of ['Tax invoice', 'KH-INV-00001', '21 November 2026', 'Kloof House (Pty) Ltd', 'VAT 4123456789', 'VAT 4987654321',
      'Acme (Pty) Ltd<br>1 Long Street', 'Accommodation · Protea', 'Tourism levy', 'VAT at 15%', zar(content.totals.totalCents), 'Booking KH-7QX3M']) {
      expect(html).toContain(s);
    }
    expect(html).toContain(`Balance</td>`);
    expect(content.balanceCents).toBe(0);
    expect(html.startsWith('<!doctype html>')).toBe(true);
  });

  it('escapes everything a person typed', () => {
    const html = renderInvoice({ ...doc, lines: [{ ...doc.lines[0], description: 'Wine "Pinot" & <b>cheese</b>' }] });
    expect(html).not.toContain('<script>');
    expect(html).toContain('Lindiwe &lt;script&gt;alert(1)&lt;/script&gt; Dube');
    expect(html).toContain('Wine &quot;Pinot&quot; &amp; &lt;b&gt;cheese&lt;/b&gt;');
    expect(esc(`'"<>&`)).toBe('&#39;&quot;&lt;&gt;&amp;');
    // A brand colour that is not a colour is not let into a style attribute.
    expect(renderInvoice(doc, { brandColor: 'red;background:url(x)' })).not.toContain('url(x)');
  });

  it('says plainly when the business is not VAT registered', () => {
    const html = renderInvoice({ ...doc, title: 'Invoice', supplier: { ...supplier, vatNumber: null } });
    expect(html).toContain('not registered for VAT, so this is not a tax invoice');
  });

  it('renders a credit note as negative amounts that name the invoice they cancel', () => {
    const html = renderInvoice({ ...doc, kind: 'credit_note', title: 'Tax credit note', number: 'KH-CN-00001', creditsNumber: 'KH-INV-00001', payments: [] });
    expect(html).toContain('Cancels KH-INV-00001');
    expect(html).toContain(`−${zar(content.totals.totalCents)}`);
    expect(html).toContain('Total credited');
  });

  it('renders a receipt with the balance left on the stay', () => {
    const r: ReceiptDocument = {
      title: 'Receipt', number: 'KH-7QX3M-R1', issuedOn: '2026-11-19', supplier, recipient: { name: 'Lindiwe Dube' }, stay,
      description: 'Payment · Card', method: 'Card', externalRef: 'PEACH-1', amountCents: 300_000, balanceAfterCents: -50_000, depositHeldAfterCents: 0,
    };
    const html = renderReceipt(r);
    for (const s of ['Receipt', 'KH-7QX3M-R1', 'Received with thanks', zar(300_000), `${zar(50_000)} in credit`, 'PEACH-1', 'not a tax invoice']) {
      expect(html).toContain(s);
    }
  });

  it('has a plain-text part with the totals', () => {
    const t = invoiceText(doc);
    expect(t).toContain('Tax invoice KH-INV-00001, 21 November 2026');
    expect(t).toContain(`Total: ${zar(content.totals.totalCents)}`);
  });
});
