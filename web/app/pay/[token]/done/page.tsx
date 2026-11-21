'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Notice } from '@/components/ui';
import { GuestPayment, guestPay } from '@/lib/payments';
import { rand } from '@/lib/rates';
import PayFrame from '../pay-frame';

/**
 * Where the gateway's form sends the guest. The API asks the gateway how the
 * checkout ended (the browser's word is not taken for it); while the gateway
 * is still deciding (3-D Secure), it asks again a few times.
 */
export default function PayDone({ params, searchParams }: { params: { token: string }; searchParams: { resourcePath?: string } }) {
  const [p, setP] = useState<GuestPayment | null>(null);
  const [err, setErr] = useState('');
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    let tries = 0;
    const ask = () => guestPay.result(params.token, searchParams.resourcePath)
      .then((r) => {
        setP(r);
        if (r.status === 'pending' && ++tries < 4) setTimeout(ask, 3000);
      })
      .catch((e) => setErr(e.message));
    ask();
  }, [params.token, searchParams.resourcePath]);

  if (err) return <PayFrame><Notice>{err}</Notice></PayFrame>;
  if (!p) return <PayFrame><p className="text-sm text-muted">Checking with the card gateway…</p></PayFrame>;
  const hold = p.intent === 'authorization';

  return (
    <PayFrame property={p.property}>
      <p className="text-[11px] uppercase tracking-[0.18em] text-muted">{p.purposeLabel} · {p.reference}</p>
      <h1 className="mt-2 font-display text-4xl font-light">{rand(p.amountCents)}</h1>
      <div className="mt-8 space-y-4">
        {p.status === 'paid' && <Notice tone="info">Thank you, {p.guestName.split(' ')[0]}. Your payment has been received.</Notice>}
        {p.status === 'authorized' && <Notice tone="info">Thank you, {p.guestName.split(' ')[0]}. The amount is held on your card, not taken.</Notice>}
        {p.status === 'pending' && <Notice tone="info">Your bank is still confirming. You can close this page; {p.property} will see the result.</Notice>}
        {p.status === 'failed' && (
          <Notice>Your card was not accepted{p.failureMessage ? `: ${p.failureMessage}` : ''}. <Link className="underline" href={`/pay/${params.token}`}>Try again</Link>.</Notice>
        )}
        {!['paid', 'authorized', 'pending', 'failed'].includes(p.status) && <Notice tone="info">This payment link is no longer open.</Notice>}
        {hold && p.status === 'authorized' && <p className="text-sm text-muted">It is released unless {p.property} needs to charge it, as agreed with you.</p>}
      </div>
    </PayFrame>
  );
}
