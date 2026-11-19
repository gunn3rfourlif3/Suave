'use client';
import { useCallback, useEffect, useState } from 'react';
import { Button, Field, Notice } from './ui';
import { balanceWords, FolioView, folios, PAYMENT_METHODS, PaymentMethod } from '@/lib/folio';
import { parseRand, rand } from '@/lib/rates';
import { longDate } from '@/lib/grid';

type Mode = 'view' | 'pay' | 'charge' | 'refund' | 'deposit';

/**
 * The stay's account: what has been charged and paid, what the guest owes or
 * has in credit, the damage deposit held beside it, and the nights still to
 * come. Owners and managers may refund and reverse; the API checks that too.
 */
export default function FolioSection({ reservationId, canManageMoney }: { reservationId: string; canManageMoney: boolean }) {
  const [f, setF] = useState<FolioView | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<Mode>('view');

  const load = useCallback(() => folios.get(reservationId).then(setF).catch((e) => setErr(e.message)), [reservationId]);
  useEffect(() => { setMode('view'); setErr(''); load(); }, [load]);

  const run = async (fn: () => Promise<FolioView>) => {
    setErr(''); setBusy(true);
    try { setF(await fn()); setMode('view'); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  if (!f) return err ? <Notice>{err}</Notice> : null;
  if (f.reservation.status === 'enquiry') return null;
  const dueUnposted = f.nights.filter((n) => n.due && !n.posted).length;
  const bal = f.totals.balanceCents;

  return (
    <section className="space-y-4">
      <div className="flex items-baseline justify-between gap-4">
        <h3 className="text-[11px] uppercase tracking-[0.18em] text-muted">Folio</h3>
        <p className="text-sm">
          <span className="text-muted">{balanceWords(bal)}</span>{' '}
          {bal !== 0 && <span className="font-display text-2xl font-light">{rand(Math.abs(bal))}</span>}
        </p>
      </div>
      {err && <Notice>{err}</Notice>}
      {!f.reconciled && <Notice>This folio and the ledger disagree. Nothing has been lost, but please tell support before taking more money on it.</Notice>}

      {f.postings.length > 0 && (
        <ol className="divide-y divide-line border-y border-line text-sm">
          {f.postings.map((p) => (
            <li key={p.id} className={`flex items-baseline gap-3 py-2 ${p.reversed ? 'text-muted line-through' : ''}`}>
              <span className="min-w-0 flex-1 break-words">{p.description}</span>
              <span className="shrink-0 tabular-nums">
                {p.guestEffectCents < 0 ? '−' : ''}{rand(p.guestEffectCents ? Math.abs(p.guestEffectCents) : p.amountCents)}
              </span>
              {canManageMoney && !p.reversed && p.kind !== 'reversal' && p.amountCents > 0 && (
                <button type="button" className="shrink-0 text-[11px] uppercase tracking-[0.16em] text-muted hover:text-ink"
                  disabled={busy}
                  onClick={() => { const reason = window.prompt('Why is this being reversed?'); if (reason?.trim()) run(() => folios.reverse(p.id, reason.trim())); }}>
                  Reverse
                </button>
              )}
            </li>
          ))}
        </ol>
      )}

      <dl className="grid grid-cols-3 gap-4 text-sm">
        <div><dt className="text-[11px] uppercase tracking-[0.16em] text-muted">Charged</dt><dd className="mt-1">{rand(f.totals.chargesCents)}</dd></div>
        <div><dt className="text-[11px] uppercase tracking-[0.16em] text-muted">Paid</dt><dd className="mt-1">{rand(f.totals.paymentsCents - f.totals.refundsCents)}</dd></div>
        <div><dt className="text-[11px] uppercase tracking-[0.16em] text-muted">Still to come</dt><dd className="mt-1">{rand(f.toComeCents)}</dd></div>
        {f.totals.depositHeldCents > 0 && (
          <div className="col-span-3"><dt className="text-[11px] uppercase tracking-[0.16em] text-muted">Damage deposit held</dt><dd className="mt-1">{rand(f.totals.depositHeldCents)}</dd></div>
        )}
      </dl>

      {mode === 'view' && (
        <div className="flex flex-wrap gap-3">
          <Button variant="quiet" onClick={() => setMode('pay')}>Take payment</Button>
          {['hold', 'confirmed', 'checked_in', 'checked_out'].includes(f.reservation.status) && <Button variant="quiet" onClick={() => setMode('charge')}>Add charge</Button>}
          {dueUnposted > 0 && <Button variant="quiet" disabled={busy} onClick={() => run(() => folios.nights(reservationId))}>Charge {dueUnposted} slept night{dueUnposted === 1 ? '' : 's'}</Button>}
          <Button variant="quiet" onClick={() => setMode('deposit')}>Deposit</Button>
          {canManageMoney && bal < 0 && <Button variant="quiet" onClick={() => setMode('refund')}>Refund</Button>}
        </div>
      )}
      {mode === 'pay' && <MoneyForm title="Take payment" busy={busy} suggest={bal > 0 ? bal : undefined} withMethod withText="Reference (optional)"
        onBack={() => setMode('view')} onSubmit={(c, m, t) => run(() => folios.pay(reservationId, { amountCents: c, method: m, reference: t || undefined }))} />}
      {mode === 'refund' && <MoneyForm title="Refund" busy={busy} suggest={-bal} withMethod withText="Reason" textRequired
        onBack={() => setMode('view')} onSubmit={(c, m, t) => run(() => folios.refund(reservationId, { amountCents: c, method: m, reason: t }))} />}
      {mode === 'charge' && <ChargeForm busy={busy} onBack={() => setMode('view')}
        onSubmit={(b) => run(() => folios.charge(reservationId, b))} />}
      {mode === 'deposit' && <DepositForm busy={busy} held={f.totals.depositHeldCents} canKeep={canManageMoney} onBack={() => setMode('view')}
        onSubmit={(b) => run(() => folios.deposit(reservationId, b))} />}

      {f.nights.some((n) => !n.posted) && (
        <p className="text-xs leading-relaxed text-muted">
          Nights are charged the morning after they are slept. Next: {longDate(f.nights.find((n) => !n.posted)!.date)}.
        </p>
      )}
    </section>
  );
}

function MoneyForm({ title, busy, suggest, withMethod, withText, textRequired, onBack, onSubmit }: {
  title: string; busy: boolean; suggest?: number; withMethod?: boolean; withText?: string; textRequired?: boolean;
  onBack: () => void; onSubmit: (cents: number, method: PaymentMethod, text: string) => void;
}) {
  const [amount, setAmount] = useState(suggest ? (suggest / 100).toFixed(2).replace('.', ',') : '');
  const [method, setMethod] = useState<PaymentMethod>('card');
  const [text, setText] = useState('');
  const cents = parseRand(amount);
  const ok = cents !== null && cents > 0 && (!textRequired || text.trim() !== '');
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (ok) onSubmit(cents!, method, text.trim()); }} className="space-y-4 border border-line p-5">
      <Field label="Amount (R)" htmlFor="fm-amount"><input id="fm-amount" className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus /></Field>
      {withMethod && (
        <Field label="How" htmlFor="fm-method">
          <select id="fm-method" className="input" value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
            {PAYMENT_METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
          </select>
        </Field>
      )}
      {withText && <Field label={withText} htmlFor="fm-text"><input id="fm-text" className="input" value={text} onChange={(e) => setText(e.target.value)} maxLength={120} /></Field>}
      <div className="flex gap-3">
        <Button type="submit" loading={busy} disabled={!ok}>{title}</Button>
        <Button type="button" variant="quiet" onClick={onBack}>Back</Button>
      </div>
    </form>
  );
}

function ChargeForm({ busy, onBack, onSubmit }: {
  busy: boolean; onBack: () => void; onSubmit: (b: { kind: 'extra' | 'room_charge'; description: string; amountCents: number; quantity: number }) => void;
}) {
  const [kind, setKind] = useState<'extra' | 'room_charge'>('extra');
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [quantity, setQuantity] = useState(1);
  const cents = parseRand(amount);
  const ok = cents !== null && cents > 0 && description.trim() !== '' && quantity >= 1;
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (ok) onSubmit({ kind, description: description.trim(), amountCents: cents!, quantity }); }} className="space-y-4 border border-line p-5">
      <Field label="What" htmlFor="fc-kind">
        <select id="fc-kind" className="input" value={kind} onChange={(e) => setKind(e.target.value as 'extra' | 'room_charge')}>
          <option value="extra">An extra (wine, transfer, spa)</option>
          <option value="room_charge">Accommodation (late check-out, an extra night)</option>
        </select>
      </Field>
      <Field label="Description" htmlFor="fc-desc"><input id="fc-desc" className="input" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} autoFocus /></Field>
      <div className="grid grid-cols-2 gap-4">
        <Field label="Each, incl. VAT (R)" htmlFor="fc-amount"><input id="fc-amount" className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
        <Field label="Quantity" htmlFor="fc-qty"><input id="fc-qty" className="input" type="number" min={1} max={999} value={quantity} onChange={(e) => setQuantity(Math.max(1, Number(e.target.value) || 1))} /></Field>
      </div>
      {kind === 'room_charge' && <p className="text-xs text-muted">The tourism levy is added on top, as it is for the stay.</p>}
      <div className="flex gap-3">
        <Button type="submit" loading={busy} disabled={!ok}>Add charge</Button>
        <Button type="button" variant="quiet" onClick={onBack}>Back</Button>
      </div>
    </form>
  );
}

function DepositForm({ busy, held, canKeep, onBack, onSubmit }: {
  busy: boolean; held: number; canKeep: boolean; onBack: () => void;
  onSubmit: (b: { action: 'hold' | 'return' | 'forfeit'; amountCents: number; method?: PaymentMethod; note?: string }) => void;
}) {
  const [action, setAction] = useState<'hold' | 'return' | 'forfeit'>(held > 0 ? 'return' : 'hold');
  const [amount, setAmount] = useState(held > 0 ? (held / 100).toFixed(2).replace('.', ',') : '');
  const [method, setMethod] = useState<PaymentMethod>('card');
  const [note, setNote] = useState('');
  const cents = parseRand(amount);
  const ok = cents !== null && cents > 0 && (action !== 'forfeit' || note.trim() !== '');
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (ok) onSubmit({ action, amountCents: cents!, method: action === 'forfeit' ? undefined : method, note: note.trim() || undefined }); }}
      className="space-y-4 border border-line p-5">
      <Field label="Damage deposit" htmlFor="fd-action" hint="Held apart from the stay: it never counts as payment.">
        <select id="fd-action" className="input" value={action} onChange={(e) => setAction(e.target.value as any)}>
          <option value="hold">Receive a deposit</option>
          {held > 0 && <option value="return">Return the deposit</option>}
          {held > 0 && canKeep && <option value="forfeit">Keep some for damage</option>}
        </select>
      </Field>
      <Field label="Amount (R)" htmlFor="fd-amount"><input id="fd-amount" className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
      {action !== 'forfeit' && (
        <Field label="How" htmlFor="fd-method">
          <select id="fd-method" className="input" value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
            {PAYMENT_METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
          </select>
        </Field>
      )}
      <Field label={action === 'forfeit' ? 'What was damaged' : 'Note (optional)'} htmlFor="fd-note">
        <input id="fd-note" className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} />
      </Field>
      <div className="flex gap-3">
        <Button type="submit" loading={busy} disabled={!ok}>Save</Button>
        <Button type="button" variant="quiet" onClick={onBack}>Back</Button>
      </div>
    </form>
  );
}
