/**
 * Invoices, credit notes and receipts as one HTML document that serves twice:
 * as the body of the email and as the page the front desk prints. One
 * renderer, so what the guest is sent and what is filed cannot differ.
 *
 * Built for mail clients first (tables, inline styles, no webfonts, no SVG,
 * no images), which also makes it print predictably. The only <style> block
 * is for print, where losing it costs nothing.
 *
 * Everything that came from a person (names, descriptions, addresses) passes
 * through esc(): a guest named "<script>" is a guest, not a script.
 */
import { DocLine, DocPayment, DocTotals, DocumentKind, longDate as formatDate, zar } from './invoice.rules';

export interface Supplier {
  tradingName: string;
  legalName: string | null;
  vatNumber: string | null;
  registrationNumber: string | null;
  address: string[];
  email: string | null;
  phone: string | null;
}

export interface Recipient {
  name: string;
  address?: string | null;
  vatNumber?: string | null;
  email?: string | null;
}

export interface StayFacts {
  reference: string;
  roomName: string;
  checkIn: string;
  checkOut: string;
}

export interface InvoiceDocument {
  kind: DocumentKind;
  title: string;
  number: string;
  issuedOn: string;
  /** For a credit note, the invoice it cancels. */
  creditsNumber?: string | null;
  supplier: Supplier;
  recipient: Recipient;
  stay: StayFacts;
  lines: DocLine[];
  totals: DocTotals;
  payments: DocPayment[];
  paidCents: number;
  balanceCents: number;
  note?: string | null;
}

export interface ReceiptDocument {
  title: string;
  number: string;
  issuedOn: string;
  supplier: Supplier;
  recipient: Recipient;
  stay: StayFacts;
  description: string;
  method: string | null;
  externalRef: string | null;
  amountCents: number;
  /** The folio after this movement: positive owed, negative in credit. */
  balanceAfterCents: number | null;
  depositHeldAfterCents: number | null;
}

export interface DocumentBrand {
  /** The header band. Seal in Cypress unless the property has its own. */
  brandColor?: string;
}

export const esc = (s?: string | null) =>
  (s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const SANS = `Jost,-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif`;
const SERIF = `'Cormorant Garamond',Georgia,'Times New Roman',serif`;
const INK = '#1F2A24';
const MUTED = '#5E625B';
const LINE = '#E3DACB';
const PAPER = '#FBF8F3';
const BONE = '#F2EDE4';
const SAND = '#C9BFAE';
const BRASS = '#B08D57';

const HEX = /^#[0-9a-f]{6}$/i;
const label = (t: string) =>
  `<div style="font-family:${SANS};font-size:10px;letter-spacing:0.18em;text-transform:uppercase;color:${MUTED};margin:0 0 6px">${esc(t)}</div>`;
const td = (content: string, style = '') => `<td style="padding:10px 0;border-bottom:1px solid ${LINE};vertical-align:top;${style}">${content}</td>`;
const num = 'text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums';

function shell(o: { title: string; brand?: DocumentBrand; body: string }): string {
  const bar = o.brand?.brandColor && HEX.test(o.brand.brandColor) ? o.brand.brandColor : INK;
  return `<!doctype html>
<html lang="en-ZA"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(o.title)}</title>
<style>@page{size:A4;margin:14mm}@media print{body{background:#fff!important}.sheet{border:0!important}.band{-webkit-print-color-adjust:exact;print-color-adjust:exact}}</style>
</head>
<body style="margin:0;padding:24px 12px;background:${BONE};font-family:${SANS};color:${INK}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse"><tr><td align="center">
<table role="presentation" class="sheet" width="100%" cellpadding="0" cellspacing="0" style="max-width:680px;border-collapse:collapse;background:${PAPER};border:1px solid ${LINE}">
<tr><td class="band" style="background:${bar};height:6px;line-height:6px;font-size:0;border-bottom:2px solid ${BRASS}">&nbsp;</td></tr>
<tr><td style="padding:36px 40px 40px">${o.body}</td></tr>
</table></td></tr></table>
</body></html>`;
}

function header(title: string, number: string, issuedOn: string, s: Supplier, extra = ''): string {
  const legal = [
    s.legalName && s.legalName !== s.tradingName ? esc(s.legalName) : '',
    s.registrationNumber ? `Reg. ${esc(s.registrationNumber)}` : '',
    s.vatNumber ? `VAT ${esc(s.vatNumber)}` : '',
  ].filter(Boolean).join(' · ');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse"><tr>
<td style="vertical-align:top">
  <div style="font-family:${SERIF};font-size:30px;font-weight:300;line-height:1.1;color:${INK}">${esc(s.tradingName)}</div>
  ${legal ? `<div style="font-size:12px;color:${MUTED};margin-top:6px">${legal}</div>` : ''}
  <div style="font-size:12px;line-height:1.6;color:${MUTED};margin-top:6px">${[...s.address, s.email, s.phone].filter(Boolean).map((x) => esc(x)).join('<br>')}</div>
</td>
<td style="vertical-align:top;text-align:right;white-space:nowrap;padding-left:16px">
  <div style="font-size:11px;letter-spacing:0.22em;text-transform:uppercase;color:${MUTED}">${esc(title)}</div>
  <div style="font-family:${SERIF};font-size:22px;font-weight:400;margin-top:4px">${esc(number)}</div>
  <div style="font-size:12px;color:${MUTED};margin-top:4px">${esc(formatDate(issuedOn))}</div>
  ${extra}
</td></tr></table>`;
}

function parties(r: Recipient, stay: StayFacts, whoLabel = 'Billed to'): string {
  const who = [esc(r.name), ...(r.address ? esc(r.address).split(/\r?\n/) : []), r.vatNumber ? `VAT ${esc(r.vatNumber)}` : '']
    .filter(Boolean).join('<br>');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-top:32px"><tr>
<td style="vertical-align:top;width:50%;padding-right:16px">${label(whoLabel)}<div style="font-size:14px;line-height:1.6">${who}</div></td>
<td style="vertical-align:top;width:50%">${label('Stay')}<div style="font-size:14px;line-height:1.6">${esc(stay.roomName)}<br>${esc(formatDate(stay.checkIn))} to ${esc(formatDate(stay.checkOut))}<br><span style="color:${MUTED}">Booking ${esc(stay.reference)}</span></div></td>
</tr></table>`;
}

export function renderInvoice(d: InvoiceDocument, brand?: DocumentBrand): string {
  const credit = d.kind === 'credit_note';
  const sign = (c: number) => zar(credit ? -c : c);
  const rows = d.lines.map((l) => `<tr>
${td(`<div style="font-size:14px">${esc(l.description)}</div>${l.detail ? `<div style="font-size:12px;color:${MUTED};margin-top:2px">${esc(l.detail)}</div>` : ''}`)}
${td(String(l.quantity), `${num};font-size:14px;padding-left:12px`)}
${td(sign(l.exclCents), `${num};font-size:14px;padding-left:12px`)}
${td(l.vatCents ? sign(l.vatCents) : '–', `${num};font-size:14px;padding-left:12px;color:${l.vatCents ? INK : MUTED}`)}
${td(sign(l.inclCents), `${num};font-size:14px;padding-left:12px`)}
</tr>`).join('');
  const th = (t: string, right = true) =>
    `<th style="padding:0 0 8px ${right ? '12px' : '0'};border-bottom:1px solid ${INK};font-family:${SANS};font-size:10px;font-weight:500;letter-spacing:0.16em;text-transform:uppercase;color:${MUTED};text-align:${right ? 'right' : 'left'}">${t}</th>`;
  const totalRow = (k: string, v: string, strong = false) => `<tr>
<td style="padding:6px 0;font-size:${strong ? '15px' : '13px'};color:${strong ? INK : MUTED}">${esc(k)}</td>
<td style="padding:6px 0 6px 24px;${num};font-size:${strong ? '15px' : '13px'}">${v}</td></tr>`;
  const totals = `<table role="presentation" cellpadding="0" cellspacing="0" align="right" style="border-collapse:collapse;margin-top:16px;min-width:280px">
${totalRow('Excluding VAT', sign(d.totals.exclCents))}
${totalRow('VAT at 15%', sign(d.totals.vatCents))}
${d.totals.levyCents ? totalRow('Tourism levy', sign(d.totals.levyCents)) : ''}
<tr><td colspan="2" style="border-top:1px solid ${INK};height:1px;line-height:1px;font-size:0">&nbsp;</td></tr>
${totalRow(credit ? 'Total credited' : 'Total', `<span style="font-family:${SERIF};font-size:24px;font-weight:400">${sign(d.totals.totalCents)}</span>`, true)}
</table>`;
  const paid = !credit && d.payments.length ? `<div style="clear:both;padding-top:28px">${label('Payments')}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">
${d.payments.map((p) => `<tr>${td(`<span style="font-size:13px;color:${MUTED}">${esc(formatDate(p.date))}</span>`, 'width:130px')}${td(`<span style="font-size:13px">${esc(p.description)}</span>`)}${td(zar(p.amountCents), `${num};font-size:13px;padding-left:12px`)}</tr>`).join('')}
<tr><td style="padding:10px 0;font-size:14px" colspan="2">${d.balanceCents > 0 ? 'Balance due' : 'Balance'}</td><td style="padding:10px 0 10px 12px;${num};font-size:14px">${zar(d.balanceCents)}</td></tr>
</table></div>` : '';
  const extra = credit && d.creditsNumber ? `<div style="font-size:12px;color:${MUTED};margin-top:4px">Cancels ${esc(d.creditsNumber)}</div>` : '';
  const body = `${header(d.title, d.number, d.issuedOn, d.supplier, extra)}
${parties(d.recipient, d.stay)}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-top:32px">
<thead><tr>${th('Description', false)}${th('Qty')}${th('Excl. VAT')}${th('VAT')}${th('Incl. VAT')}</tr></thead>
<tbody>${rows || `<tr>${td(`<span style="color:${MUTED};font-size:14px">Nothing was charged.</span>`)}<td colspan="4"></td></tr>`}</tbody>
</table>
${totals}
${paid}
<div style="clear:both;padding-top:32px;font-size:12px;line-height:1.6;color:${MUTED}">
${credit ? 'This credit note cancels the invoice named above in full. A corrected invoice follows it.' : 'Prices include VAT at 15%. The tourism levy is collected on accommodation and carries no VAT.'}
${d.note ? `<br>${esc(d.note)}` : ''}
${d.supplier.vatNumber ? '' : '<br>This business is not registered for VAT, so this is not a tax invoice.'}
</div>
<div style="padding-top:28px;border-top:1px solid ${LINE};margin-top:28px;font-family:${SERIF};font-size:18px;font-style:italic;font-weight:300;color:${INK}">${credit ? '' : 'Thank you for staying with us.'}</div>`;
  return shell({ title: `${d.title} ${d.number} · ${d.supplier.tradingName}`, brand, body });
}

export function renderReceipt(d: ReceiptDocument, brand?: DocumentBrand): string {
  const out = d.title === 'Refund' || d.title === 'Deposit returned';
  const facts = [
    ['For', d.description],
    d.method ? ['Paid by', d.method] : null,
    d.externalRef ? ['Reference', d.externalRef] : null,
    d.balanceAfterCents !== null
      ? ['Balance on the stay', d.balanceAfterCents > 0 ? `${zar(d.balanceAfterCents)} to pay` : d.balanceAfterCents < 0 ? `${zar(-d.balanceAfterCents)} in credit` : 'Nothing owing']
      : null,
    d.depositHeldAfterCents ? ['Damage deposit held', zar(d.depositHeldAfterCents)] : null,
  ].filter(Boolean) as string[][];
  const body = `${header(d.title, d.number, d.issuedOn, d.supplier)}
${parties(d.recipient, d.stay, d.title === 'Refund' || d.title === 'Deposit returned' ? 'Paid to' : 'Received from')}
<div style="margin-top:36px;padding:24px;background:${BONE};border:1px solid ${LINE}">
  ${label(out ? 'Paid to you' : 'Received with thanks')}
  <div style="font-family:${SERIF};font-size:36px;font-weight:300">${zar(d.amountCents)}</div>
</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-top:24px">
${facts.map(([k, v]) => `<tr>${td(`<span style="font-size:13px;color:${MUTED}">${esc(k)}</span>`, 'width:180px')}${td(`<span style="font-size:14px">${esc(v)}</span>`)}</tr>`).join('')}
</table>
<div style="padding-top:24px;font-size:12px;line-height:1.6;color:${MUTED}">A receipt is not a tax invoice. ${out ? '' : 'The tax invoice for the stay is issued at check-out.'}</div>
<div style="height:1px;background:${SAND};margin-top:28px;font-size:0;line-height:1px">&nbsp;</div>`;
  return shell({ title: `${d.title} ${d.number} · ${d.supplier.tradingName}`, brand, body });
}

/** The plain-text part of the email: some clients and every screen reader start here. */
export function invoiceText(d: InvoiceDocument): string {
  const L = d.lines.map((l) => `${l.description}${l.quantity > 1 ? ` (${l.quantity})` : ''}: ${zar(l.inclCents)}`);
  return [
    `${d.title} ${d.number}, ${formatDate(d.issuedOn)}`,
    d.supplier.tradingName + (d.supplier.vatNumber ? ` (VAT ${d.supplier.vatNumber})` : ''),
    `${d.stay.roomName}, ${formatDate(d.stay.checkIn)} to ${formatDate(d.stay.checkOut)} (booking ${d.stay.reference})`,
    '', ...L, '',
    `VAT included: ${zar(d.totals.vatCents)}`,
    `Total: ${zar(d.totals.totalCents)}`,
    d.kind === 'invoice' ? `Paid: ${zar(d.paidCents)}` : '',
  ].filter((x) => x !== '').join('\n');
}

export function receiptText(d: ReceiptDocument): string {
  return [`${d.title} ${d.number}, ${formatDate(d.issuedOn)}`, d.supplier.tradingName, `${d.description}: ${zar(d.amountCents)}`,
    `Booking ${d.stay.reference}`].join('\n');
}
