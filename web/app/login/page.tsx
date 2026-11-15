'use client';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, auth } from '@/lib/api';
import { useBrand } from '@/components/brand-provider';
import Seal from '@/components/seal';
import { Button, Field, Notice } from '@/components/ui';

export default function LoginPage() {
  const router = useRouter();
  const brand = useBrand();
  const [stage, setStage] = useState<'request' | 'verify'>('request');
  const [destination, setDestination] = useState('');
  const [code, setCode] = useState('');
  const [remember, setRemember] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  // Only show "Signing you in" when there is a remembered device to try.
  const [resuming, setResuming] = useState(true);
  const codeRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (auth.get()) { router.replace('/'); return; }
    api.deviceLogin()
      .then((s) => { if (s?.accessToken) { auth.set(s.accessToken); router.replace('/'); } else setResuming(false); })
      .catch(() => setResuming(false));
  }, [router]);

  useEffect(() => { if (stage === 'verify') codeRef.current?.focus(); }, [stage]);

  const request = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setErr(''); setBusy(true);
    try {
      await api.requestOtp(destination.trim());
      // Only the newest challenge is checked, so a stale code left in the field
      // would burn an attempt against the new one on the obvious resend-verify.
      setCode('');
      setStage('verify');
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const verify = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setErr(''); setBusy(true);
    try {
      const { accessToken } = await api.verifyOtp(destination.trim(), code.trim(), remember);
      auth.set(accessToken);
      router.replace('/');
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const isSuave = brand.slug === 'default';

  return (
    <div className="grid min-h-screen grid-rows-[auto_1fr] bg-bg md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] md:grid-rows-1">
      <aside className="flex flex-col justify-between bg-brand px-page py-10 text-onbrand md:py-page">
        <div className="flex items-center gap-3">
          <Seal size={44} />
          <span className="font-display text-2xl font-light uppercase tracking-wordmark">{brand.logo.text}</span>
        </div>
        <div className="hidden md:block">
          <Seal size={168} className="mb-10 opacity-90" />
          <p className="max-w-sm font-display text-4xl font-light leading-tight">
            {brand.tagline ?? 'Hospitality, quietly run.'}
          </p>
        </div>
        <p className="hidden text-xs uppercase tracking-[0.2em] text-mist md:block">
          {isSuave ? 'Suave' : `${brand.name} · on Suave`}
        </p>
      </aside>

      <section className="flex items-center justify-center px-4 py-12 sm:px-page">
        <div className="card w-full max-w-md px-8 py-10 sm:px-10">
          {resuming ? (
            <p className="text-sm text-muted">Signing you in…</p>
          ) : (
            <>
              <h1 className="font-display text-4xl font-light leading-tight text-ink">
                {stage === 'request' ? <>Welcome <em>back</em>.</> : <>Check your <em>inbox</em>.</>}
              </h1>
              <p className="mt-3 text-sm leading-relaxed text-muted">
                {stage === 'request'
                  ? `Sign in to ${brand.name} with a one-time code. No password to remember.`
                  : `We sent a six-digit code to ${destination.trim()}. It expires in a few minutes.`}
              </p>

              {err && <div className="mt-6"><Notice>{err}</Notice></div>}

              {stage === 'request' ? (
                <form onSubmit={request} className="mt-8 space-y-6">
                  <Field label="Email or mobile number" htmlFor="destination"
                    hint="Mobile numbers in international format, for example +27 82 123 4567.">
                    <input id="destination" className="input" autoComplete="username" autoFocus
                      value={destination} onChange={(e) => setDestination(e.target.value)}
                      placeholder="you@yourproperty.co.za" />
                  </Field>
                  <Button type="submit" className="w-full" loading={busy} disabled={!destination.trim()}>Send code</Button>
                </form>
              ) : (
                <form onSubmit={verify} className="mt-8 space-y-6">
                  <Field label="Six-digit code" htmlFor="code">
                    <input id="code" ref={codeRef} className="input text-center font-display text-3xl font-light tracking-[0.5em]"
                      inputMode="numeric" autoComplete="one-time-code" maxLength={6}
                      value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
                  </Field>
                  <label className="flex items-center gap-3 text-sm text-ink">
                    <input type="checkbox" className="h-4 w-4 accent-[var(--brand)]"
                      checked={remember} onChange={(e) => setRemember(e.target.checked)} />
                    Remember this device for 30 days
                  </label>
                  <Button type="submit" className="w-full" loading={busy} disabled={code.length !== 6}>Sign in</Button>
                  <div className="flex justify-between text-sm">
                    <button type="button" className="text-muted underline-offset-4 hover:text-ink hover:underline"
                      onClick={() => { setStage('request'); setErr(''); }}>Use a different address</button>
                    <button type="button" className="text-muted underline-offset-4 hover:text-ink hover:underline"
                      onClick={() => request()} disabled={busy}>Send a new code</button>
                  </div>
                </form>
              )}
            </>
          )}
        </div>
      </section>
    </div>
  );
}
