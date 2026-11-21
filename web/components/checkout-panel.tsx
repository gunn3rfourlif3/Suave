'use client';
import { useEffect, useState } from 'react';
import { Button, Field, Notice } from './ui';
import { billing, CheckoutInput, CheckoutPreview, deliveryWords, SettleResult } from '@/lib/billing';
import { PAYMENT_METHODS, PaymentMethod } from '@/lib/folio';
import { parseRand, rand, randInput } from '@/lib/rates';

/**
 * Checking a guest out in one step: every night of the stay is charged, what
 * is owed is taken, the damage deposit is returned or kept, card holds are
 * released and the folio is settled, which issues the invoice. If the guest
 * cannot leave square, the API refuses and nothing has happened.
 */
export default function CheckoutPanel({ reservationId, canManageMoney, onBack, onDone }: {
  reservationId: string; canManageMoney: boolean; onBack: () => void; onDone: (r: SettleResult) => void;
}) {
  const [p, setP] = useState<CheckoutPreview | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('card');
  const [reference, setReference] = useState('');
  const [depAction, setDepAction] = useState<'return' | 'forfeit' | 'later'>('return');
  const [depAmount, setDepAmount] = useState('');
  const [depMethod, setDepMethod] = useState<PaymentMethod>('card');
  const [depNote, setDepNote] = useState('');
  const [company, setCompany] = useState(false);
  const [toName, setToName] = useState('');
  const [toAddress, setToAddress] = useState('');
  const [toVat, setToVat] = useState('');
  const [email, setEmail] = useState(true);
  const [emailTo, setEmailTo] = useState('');
  const [release, setRelease] = useState(true);
  const [leaveOpen, setLeaveOpen] = useState(false);

  useEffect(() => {
    billing.preview(reservationId).then((x) => {
      setP(x);
      if (x.balanceCents > 0) setAmount(randInput(x.balanceCents));
      if (x.depositHeldCents > 0) setDepAmount(randInput(x.depositHeldCents));
    }).catch((e) => setErr(e.message));
  }, [reservationId]);

  if (!p) return err ? <Notice>{err}</Notice> : <p className="text-sm text-muted">Working out the bill…</p>;
  if (!p.canCheckOut) return <Notice tone="info">Only a guest who is in house can be checked out.</Notice>;

  const payCents = amount.trim() ? parseRand(amount) : null;
  const depCents = depAmount.trim() ? parseRand(depAmount) : null;
  const owedAfter = p.balanceCents - (payCents ?? 0);
  const ok = (amount.trim() === '' || (payCents !== null && payCents > 0))
    && (p.depositHeldCents === 0 || depAction === 'later' || (depCents !== null && depCents > 0 && (depAction !== 'forfeit' || depNote.trim() !== '')))
    && (!company || toName.trim() !== '')
    && (owedAfter <= 0 || leaveOpen);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ok) return;
    const body: CheckoutInput = {
      payment: payCents ? { amountCents: payCents, method, reference: reference.trim() || undefined } : undefined,
      deposit: p.depositHeldCents > 0 && depAction !== 'later' && depCents
        ? { action: depAction, amountCents: depCents, method: depAction === 'return' ? depMethod : undefined, note: depNote.trim() || undefined }
        : undefined,
      invoiceTo: company ? { name: toName.trim(), address: toAddress.trim() || undefined, vatNumber: toVat.trim() || undefined } : undefined,
      email: email && !!(emailTo.trim() || p.guestEmail),
      emailTo: emailTo.trim() || undefined,
      releaseCardHolds: release,
      leaveBalanceOpen: leaveOpen || undefined,
    };
    setErr(''); setBusy(true);
    try { onDone(await billing.checkout(reservationId, body)); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const row = (k: string, v: React.ReactNode) => (
    <div className="flex items-baseline justify-between gap-4 py-2"><dt className="text-muted">{k}</dt><dd className="tabular-nums">{v}</dd></div>
  );

  return (
    <form onSubmit={submit} className="space-y-5 border border-line p-5">
      <h3 className="font-display text-2xl font-light">Check out</h3>
      {err && <Notice>{err}</Notice>}
      <dl className="divide-y divide-line border-y border-line text-sm">
        {p.nightsToCharge > 0 && row(`${p.nightsToCharge} night${p.nightsToCharge === 1 ? '' : 's'} still to charge`, rand(p.nightsToChargeCents))}
        {row('Charged for the stay', rand(p.chargesCents))}
        {row(p.balanceCents >= 0 ? 'Still to pay' : 'In credit', <span className="font-display text-xl font-light">{rand(Math.abs(p.balanceCents))}</span>)}
        {p.depositHeldCents > 0 && row('Damage deposit held', rand(p.depositHeldCents))}
      </dl>
      {p.earlyNights > 0 && (
        <Notice tone="info">
          Leaving {p.earlyNights} night{p.earlyNights === 1 ? '' : 's'} early. Booked nights are charged; to give them back, change the stay first.
        </Notice>
      )}

      {p.balanceCents > 0 && (
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Take now (R)" htmlFor="co-amount"><input id="co-amount" className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
          <Field label="How" htmlFor="co-method">
            <select id="co-method" className="input" value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
              {PAYMENT_METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
            </select>
          </Field>
          <Field label="Reference" htmlFor="co-ref"><input id="co-ref" className="input" value={reference} onChange={(e) => setReference(e.target.value)} maxLength={120} /></Field>
        </div>
      )}
      {p.balanceCents < 0 && <p className="text-sm text-muted">The folio is in credit. It stays open until an owner or manager refunds the guest, then it settles.</p>}

      {p.depositHeldCents > 0 && (
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Damage deposit" htmlFor="co-dep">
            <select id="co-dep" className="input" value={depAction} onChange={(e) => setDepAction(e.target.value as any)}>
              <option value="return">Return it</option>
              {canManageMoney && <option value="forfeit">Keep some for damage</option>}
              <option value="later">Decide after the room is inspected</option>
            </select>
          </Field>
          {depAction !== 'later' && <Field label="Amount (R)" htmlFor="co-dep-amount"><input id="co-dep-amount" className="input" inputMode="decimal" value={depAmount} onChange={(e) => setDepAmount(e.target.value)} /></Field>}
          {depAction === 'return' && (
            <Field label="Back by" htmlFor="co-dep-method">
              <select id="co-dep-method" className="input" value={depMethod} onChange={(e) => setDepMethod(e.target.value as PaymentMethod)}>
                {PAYMENT_METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
              </select>
            </Field>
          )}
          {depAction === 'forfeit' && <Field label="What was damaged" htmlFor="co-dep-note"><input id="co-dep-note" className="input" value={depNote} onChange={(e) => setDepNote(e.target.value)} maxLength={300} /></Field>}
        </div>
      )}
      {p.depositHeldCents > 0 && depAction === 'later' && <p className="text-sm text-muted">The folio stays open until the deposit is returned or kept.</p>}

      {(p.cardHolds.length > 0 || p.openLinks.length > 0) && (
        <div className="space-y-2 text-sm">
          {p.cardHolds.length > 0 && (
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" checked={release} onChange={(e) => setRelease(e.target.checked)} />
              <span>Release card holds: {p.cardHolds.map((h) => `${h.label.toLowerCase()} ${rand(h.amountCents)}`).join(', ')}</span>
            </label>
          )}
          {p.openLinks.length > 0 && <p className="text-muted">Unpaid payment links close: {p.openLinks.map((l) => l.label.toLowerCase()).join(', ')}.</p>}
        </div>
      )}

      <div className="space-y-3">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={company} onChange={(e) => setCompany(e.target.checked)} />
          Make the invoice out to a company
        </label>
        {company && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Company name" htmlFor="co-to-name"><input id="co-to-name" className="input" value={toName} onChange={(e) => setToName(e.target.value)} maxLength={160} /></Field>
            <Field label="Their VAT number" htmlFor="co-to-vat"><input id="co-to-vat" className="input" inputMode="numeric" value={toVat} onChange={(e) => setToVat(e.target.value)} maxLength={20} /></Field>
            <div className="sm:col-span-2">
              <Field label="Address" htmlFor="co-to-addr" hint={p.fullTaxInvoice ? 'Over R5 000 a full tax invoice names the recipient’s address.' : undefined}>
                <textarea id="co-to-addr" className="input min-h-[72px]" value={toAddress} onChange={(e) => setToAddress(e.target.value)} maxLength={400} />
              </Field>
            </div>
          </div>
        )}
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={email} onChange={(e) => setEmail(e.target.checked)} />
          Email the {p.vatRegistered ? 'tax invoice' : 'invoice'} {p.guestEmail ? `to ${p.guestEmail}` : ''}
        </label>
        {email && (
          <Field label={p.guestEmail ? 'Or send it to' : 'Send it to'} htmlFor="co-email">
            <input id="co-email" type="email" className="input" value={emailTo} onChange={(e) => setEmailTo(e.target.value)} placeholder={p.guestEmail ?? 'guest@example.com'} />
          </Field>
        )}
        {!p.vatRegistered && <p className="text-xs text-muted">No VAT number is set on the property, so this will be an invoice, not a tax invoice.</p>}
        {canManageMoney && owedAfter > 0 && (
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={leaveOpen} onChange={(e) => setLeaveOpen(e.target.checked)} />
            <span>Let the guest leave owing {rand(owedAfter)} (they will pay by EFT). The folio stays open.</span>
          </label>
        )}
        {!canManageMoney && owedAfter > 0 && <p className="text-sm text-muted">Take the {rand(owedAfter)} still owed to check out.</p>}
      </div>

      <div className="flex gap-3">
        <Button type="submit" loading={busy} disabled={!ok}>Check out</Button>
        <Button type="button" variant="quiet" onClick={onBack}>Back</Button>
      </div>
    </form>
  );
}

/** What happened at checkout, in a line or two. */
export function SettleOutcome({ r }: { r: SettleResult }) {
  return (
    <div className="space-y-3">
      {r.settled && r.invoice && (
        <Notice tone="info">
          Settled. {r.invoice.title} {r.invoice.number} for {rand(r.invoice.totalCents)} issued.
          {r.creditNote ? ` ${r.creditNote.number} cancels ${r.creditNote.creditsNumber}.` : ''}
          {r.emailed ? ` ${deliveryWords(r.emailed)}` : ''}{' '}
          <a className="underline underline-offset-4" href={`/print/invoice/${r.invoice.id}`} target="_blank" rel="noopener">Print</a>
        </Notice>
      )}
      {r.settled && !r.invoice && <Notice tone="info">Settled. Nothing was charged, so no invoice was issued.</Notice>}
      {!r.settled && r.problems.map((x) => <Notice key={x} tone="info">The folio stays open: {x}</Notice>)}
      {r.warnings.map((w) => <Notice key={w}>{w}</Notice>)}
    </div>
  );
}
