'use client';
import { useCallback, useEffect, useState } from 'react';
import { Button, Field, Notice } from './ui';
import { ActionResult, Payment, payments, PaymentsView, Purpose, PURPOSES, STATUS_TONE } from '@/lib/payments';
import { parseRand, rand } from '@/lib/rates';

const when = (iso: string) =>
  new Intl.DateTimeFormat('en-ZA', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Africa/Johannesburg' }).format(new Date(iso));
const day = (iso: string) => new Intl.DateTimeFormat('en-ZA', { day: 'numeric', month: 'long', timeZone: 'Africa/Johannesburg' }).format(new Date(iso));

type Form = { kind: 'ask' } | { kind: 'capture' | 'refund'; payment: Payment } | null;

/**
 * Card payments on the stay: links the guest pays through, holds on the
 * card, and what was taken. Money that moves here also lands on the folio,
 * so the folio is told to reload after every change. Owners and managers
 * charge holds and refund; the API checks that too.
 */
export default function PaymentsSection({ reservationId, canManageMoney, onMoneyMoved }: {
  reservationId: string; canManageMoney: boolean; onMoneyMoved: () => void;
}) {
  const [v, setV] = useState<PaymentsView | null>(null);
  const [err, setErr] = useState('');
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<Form>(null);
  const [copied, setCopied] = useState('');

  const load = useCallback(() => payments.list(reservationId).then(setV).catch((e) => setErr(e.message)), [reservationId]);
  useEffect(() => { setForm(null); setErr(''); setInfo(''); load(); }, [load]);

  const run = async (fn: () => Promise<Payment | ActionResult>) => {
    setErr(''); setInfo(''); setBusy(true);
    try {
      const out = await fn();
      if ('outcome' in out && out.message) (out.outcome === 'failed' ? setErr : setInfo)(out.message);
      setForm(null);
      await load();
      onMoneyMoved();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const copy = async (p: Payment) => {
    try { await navigator.clipboard.writeText(p.payUrl!); setCopied(p.id); setTimeout(() => setCopied(''), 2000); }
    catch { window.prompt('Copy this link for the guest:', p.payUrl!); }
  };

  if (!v) return err ? <Notice>{err}</Notice> : null;
  if (!v.payable && v.payments.length === 0) return null;

  return (
    <section className="space-y-4">
      <div className="flex items-baseline justify-between gap-4">
        <h3 className="text-[11px] uppercase tracking-[0.18em] text-muted">Card payments</h3>
        {v.provider === 'dev' && <span className="text-[11px] uppercase tracking-[0.16em] text-clay">Test gateway</span>}
      </div>
      {err && <Notice>{err}</Notice>}
      {info && <Notice tone="info">{info}</Notice>}

      {v.payments.length > 0 && (
        <ol className="divide-y divide-line border-y border-line text-sm">
          {v.payments.map((p) => (
            <li key={p.id} className="space-y-2 py-3">
              <div className="flex flex-wrap items-baseline gap-3">
                <span className="min-w-0 flex-1">{p.purposeLabel}</span>
                <span className="tabular-nums">{rand(p.amountCents)}</span>
                <span className={`px-2 py-[2px] text-[10px] uppercase tracking-[0.16em] ${STATUS_TONE[p.status]}`}>{p.statusLabel}</span>
              </div>
              <p className="text-xs leading-relaxed text-muted">
                {p.status === 'pending' && <>Link open until {when(p.linkExpiresAt)}.</>}
                {p.status === 'failed' && <>Last attempt declined{p.failureMessage ? `: ${p.failureMessage}` : ''}. The guest can try again until {when(p.linkExpiresAt)}.</>}
                {p.status === 'authorized' && <>Held on the card{p.authorizedUntil ? ` until about ${day(p.authorizedUntil)}` : ''}. Nothing has been taken.</>}
                {p.status === 'captured' && <>Charged {rand(p.capturedCents)} of the hold; the rest was released.</>}
                {(p.status === 'paid' || p.status === 'captured') && p.refundedCents > 0 && <> Refunded {rand(p.refundedCents)}.</>}
                {p.note && <> {p.note}</>}
              </p>
              {p.review && (
                <Notice>Check this payment against the gateway: {p.events?.filter((e) => e.message).slice(-1)[0]?.message ?? 'the gateway reported something unexpected.'}</Notice>
              )}
              <div className="flex flex-wrap gap-4 text-[11px] uppercase tracking-[0.16em]">
                {p.payUrl && (
                  <>
                    <button type="button" className="text-ink underline-offset-4 hover:underline" onClick={() => copy(p)}>{copied === p.id ? 'Copied' : 'Copy link'}</button>
                    <a className="text-muted underline-offset-4 hover:text-ink hover:underline" href={p.payUrl} target="_blank" rel="noreferrer">Open</a>
                    <button type="button" disabled={busy} className="text-muted hover:text-ink" onClick={() => run(() => payments.cancel(p.id))}>Cancel link</button>
                  </>
                )}
                {p.status === 'authorized' && (
                  <button type="button" disabled={busy} className="text-ink hover:underline" onClick={() => run(() => payments.release(p.id))}>Release hold</button>
                )}
                {p.status === 'authorized' && canManageMoney && (
                  <button type="button" disabled={busy} className="text-muted hover:text-ink" onClick={() => setForm({ kind: 'capture', payment: p })}>Charge it</button>
                )}
                {canManageMoney && p.refundableCents > 0 && (
                  <button type="button" disabled={busy} className="text-muted hover:text-ink" onClick={() => setForm({ kind: 'refund', payment: p })}>Refund to card</button>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}

      {!form && v.payable && <Button variant="quiet" onClick={() => setForm({ kind: 'ask' })}>Ask for a card payment</Button>}
      {form?.kind === 'ask' && <AskForm suggest={v.suggest} busy={busy} onBack={() => setForm(null)}
        onSubmit={(b) => run(() => payments.request(reservationId, b))} />}
      {form && form.kind !== 'ask' && (
        <AmountForm key={form.payment.id + form.kind} busy={busy} onBack={() => setForm(null)}
          title={form.kind === 'capture' ? 'Charge the hold' : 'Refund to card'}
          max={form.kind === 'capture' ? form.payment.amountCents : form.payment.refundableCents}
          hint={form.kind === 'capture' ? 'Charge less than the hold and the rest is released.' : 'Only what is in credit on the folio can go back; reverse a charge first if need be.'}
          onSubmit={(amountCents, reason) => run(() => form.kind === 'capture'
            ? payments.capture(form.payment.id, { amountCents, reason })
            : payments.refund(form.payment.id, { amountCents, reason }))} />
      )}
    </section>
  );
}

function AskForm({ suggest, busy, onBack, onSubmit }: {
  suggest: Record<Purpose, number>; busy: boolean; onBack: () => void; onSubmit: (b: { purpose: Purpose; amountCents?: number; note?: string }) => void;
}) {
  const [purpose, setPurpose] = useState<Purpose>('deposit');
  const fmt = (c: number) => (c ? (c / 100).toFixed(2).replace('.', ',') : '');
  const [amount, setAmount] = useState(fmt(suggest.deposit));
  const [note, setNote] = useState('');
  const cents = parseRand(amount);
  const ok = cents !== null && cents > 0;
  const meta = PURPOSES.find((p) => p.value === purpose)!;
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (ok) onSubmit({ purpose, amountCents: cents!, note: note.trim() || undefined }); }} className="space-y-4 border border-line p-5">
      <Field label="Ask for" htmlFor="pa-purpose" hint={meta.hint}>
        <select id="pa-purpose" className="input" value={purpose} onChange={(e) => { const p = e.target.value as Purpose; setPurpose(p); setAmount(fmt(suggest[p])); }}>
          {PURPOSES.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
        </select>
      </Field>
      <Field label="Amount (R)" htmlFor="pa-amount"><input id="pa-amount" className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
      <Field label="Note (optional)" htmlFor="pa-note"><input id="pa-note" className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} /></Field>
      <p className="text-xs leading-relaxed text-muted">This makes a link to send the guest. They pay on the card gateway's own page; Suave never sees the card.</p>
      <div className="flex gap-3">
        <Button type="submit" loading={busy} disabled={!ok}>Make the link</Button>
        <Button type="button" variant="quiet" onClick={onBack}>Back</Button>
      </div>
    </form>
  );
}

function AmountForm({ title, max, hint, busy, onBack, onSubmit }: {
  title: string; max: number; hint: string; busy: boolean; onBack: () => void; onSubmit: (cents: number, reason: string) => void;
}) {
  const [amount, setAmount] = useState((max / 100).toFixed(2).replace('.', ','));
  const [reason, setReason] = useState('');
  const cents = parseRand(amount);
  const ok = cents !== null && cents > 0 && cents <= max && reason.trim() !== '';
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (ok) onSubmit(cents!, reason.trim()); }} className="space-y-4 border border-line p-5">
      <Field label={`Amount (R), up to ${rand(max)}`} htmlFor="pm-amount" hint={hint}>
        <input id="pm-amount" className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus />
      </Field>
      <Field label="Reason" htmlFor="pm-reason"><input id="pm-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} /></Field>
      <div className="flex gap-3">
        <Button type="submit" loading={busy} disabled={!ok}>{title}</Button>
        <Button type="button" variant="quiet" onClick={onBack}>Back</Button>
      </div>
    </form>
  );
}
