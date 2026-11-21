'use client';
import { useEffect, useRef, useState } from 'react';
import { Button, Notice } from '@/components/ui';
import { GuestPayment, guestPay } from '@/lib/payments';
import { rand } from '@/lib/rates';
import PayFrame from './pay-frame';

const until = (iso: string) =>
  new Intl.DateTimeFormat('en-ZA', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Africa/Johannesburg' }).format(new Date(iso));

/**
 * The guest's payment page, opened from the link the property sent. The card
 * is typed into the gateway's own form (Peach's widget), never into Suave.
 * With the dev gateway, Approve and Decline stand in for the form.
 */
export default function PayPage({ params }: { params: { token: string } }) {
  const [p, setP] = useState<GuestPayment | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const mounted = useRef(false);

  useEffect(() => {
    if (mounted.current) return; // one checkout per visit, even in React's double-run development mode
    mounted.current = true;
    guestPay.get(params.token).then(setP).catch((e) => setErr(e.message));
  }, [params.token]);

  // The gateway's card form script, once the form it fills is on the page.
  useEffect(() => {
    const url = p?.checkout?.widgetUrl;
    if (!p?.payable || !url || document.querySelector('script[data-pay-widget]')) return;
    (window as any).wpwlOptions = { style: 'plain', locale: 'en', showCVVHint: true };
    const s = document.createElement('script');
    s.src = url;
    s.async = true;
    s.dataset.payWidget = '1';
    if (p.checkout?.integrity) { s.integrity = p.checkout.integrity; s.crossOrigin = 'anonymous'; }
    document.body.appendChild(s);
  }, [p]);

  if (err) return <PayFrame><Notice>{err}</Notice></PayFrame>;
  if (!p) return <PayFrame><p className="text-sm text-muted">One moment…</p></PayFrame>;

  const hold = p.intent === 'authorization';
  const done = ['paid', 'captured', 'authorized'].includes(p.status);
  const decide = async (approve: boolean) => {
    setBusy(true); setErr('');
    try { setP(await guestPay.dev(params.token, approve)); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  return (
    <PayFrame property={p.property}>
      <p className="text-[11px] uppercase tracking-[0.18em] text-muted">{p.purposeLabel} · {p.reference}</p>
      <h1 className="mt-2 font-display text-4xl font-light">{rand(p.amountCents)}</h1>
      <p className="mt-2 text-sm">{p.guestName}, {p.stay}</p>
      <p className="mt-4 text-sm leading-relaxed text-muted">
        {hold
          ? 'This amount is held on your card, not taken. It is released unless the property needs to charge it, as agreed with you.'
          : 'This amount is taken from your card now and kept against your stay.'}
      </p>

      <div className="mt-8 space-y-4">
        {done && <Notice tone="info">{hold ? 'Thank you. The amount is held on your card.' : 'Thank you. Your payment has been received.'}</Notice>}
        {p.status === 'failed' && p.payable && <Notice>Your card was not accepted{p.failureMessage ? `: ${p.failureMessage}` : ''}. You can try again, or use another card.</Notice>}
        {!done && !p.payable && <Notice tone="info">This payment link is no longer open. Please contact {p.property} if you still need to pay.</Notice>}
        {p.unavailable && <Notice>{p.unavailable}</Notice>}

        {p.payable && p.checkout && !p.checkout.dev && p.checkout.widgetUrl && (
          <div className="card p-6">
            <form action={`/pay/${params.token}/done`} className="paymentWidgets" data-brands={p.checkout.brands.join(' ')} />
          </div>
        )}
        {p.payable && p.checkout?.dev && (
          <div className="card space-y-4 p-6">
            <p className="text-sm text-muted">Test gateway: no card is charged. Amounts ending in 51 cents are declined.</p>
            <div className="flex gap-3">
              <Button loading={busy} onClick={() => decide(true)}>{hold ? 'Approve hold' : 'Approve payment'}</Button>
              <Button variant="quiet" disabled={busy} onClick={() => decide(false)}>Decline</Button>
            </div>
          </div>
        )}
        {p.payable && <p className="text-xs text-muted">This link works until {until(p.linkExpiresAt)}. Card details go straight to the card gateway; {p.property} never sees them.</p>}
      </div>
    </PayFrame>
  );
}
