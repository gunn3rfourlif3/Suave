'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Button, Field, Notice } from '@/components/ui';
import { GuestSummary, guests } from '@/lib/guests';
import { shortDate } from '@/lib/rates';

/**
 * Everyone the house has looked after. Search by name, email or phone; VIPs
 * first. A guest is usually created by their first booking, so adding one by
 * hand is for the regular who phones before they book.
 */
export default function GuestsPage() {
  const [q, setQ] = useState('');
  const [vipOnly, setVipOnly] = useState(false);
  const [list, setList] = useState<GuestSummary[] | null>(null);
  const [err, setErr] = useState('');
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // Debounced so each keystroke does not cost a query.
    const t = setTimeout(() => {
      guests.list(q, vipOnly).then((l) => { setList(l); setErr(''); }).catch((e) => setErr(e.message));
    }, 220);
    return () => clearTimeout(t);
  }, [q, vipOnly]);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr('');
    try {
      const g = await guests.create({ name: name.trim(), email: email.trim() || null, phone: phone.trim() || null });
      window.location.href = `/guests/${g.id}`;
    } catch (e: any) { setErr(e.message); setBusy(false); }
  };

  return (
    <div className="max-w-6xl">
      <div className="flex flex-wrap items-end justify-between gap-6">
        <div>
          <p className="text-xs uppercase tracking-[0.2em] text-muted">Guests</p>
          <h1 className="mt-3 font-display text-5xl font-light leading-tight">The <em>guest book</em></h1>
        </div>
        {!adding && <Button onClick={() => setAdding(true)}>Add a guest</Button>}
      </div>

      {adding && (
        <form onSubmit={add} className="card mt-8 grid gap-5 p-8 md:grid-cols-3">
          <Field label="Name" htmlFor="ng-name"><input id="ng-name" className="input" value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} autoFocus /></Field>
          <Field label="Email" htmlFor="ng-email"><input id="ng-email" type="email" className="input" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
          <Field label="Phone" htmlFor="ng-phone" hint="Any format; saved as +27…"><input id="ng-phone" type="tel" className="input" value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
          <div className="flex gap-3 md:col-span-3">
            <Button type="submit" loading={busy} disabled={!name.trim()}>Add guest</Button>
            <Button type="button" variant="quiet" onClick={() => setAdding(false)}>Cancel</Button>
          </div>
        </form>
      )}

      <div className="mt-8 flex flex-wrap items-center gap-4">
        <input aria-label="Search guests" className="input max-w-md" placeholder="Name, email or phone" value={q} onChange={(e) => setQ(e.target.value)} />
        <label className="flex items-center gap-2 text-sm text-muted">
          <input type="checkbox" checked={vipOnly} onChange={(e) => setVipOnly(e.target.checked)} /> VIPs only
        </label>
      </div>

      {err && <div className="mt-6"><Notice>{err}</Notice></div>}

      {list && list.length === 0 && (
        <div className="card mt-6 p-10">
          <p className="font-display text-3xl font-light">{q || vipOnly ? 'No one matches that.' : 'No guests yet.'}</p>
          {!q && !vipOnly && <p className="mt-3 text-[15px] text-muted">Each booking adds its guest here.</p>}
        </div>
      )}

      {list && list.length > 0 && (
        <ul className="card mt-6 divide-y divide-line">
          {list.map((g) => (
            <li key={g.id}>
              <Link href={`/guests/${g.id}`} className="flex flex-wrap items-center gap-x-8 gap-y-2 px-6 py-5 transition hover:bg-tint">
                <div className="min-w-[14rem] flex-1">
                  <div className="flex items-center gap-3">
                    <span className="font-display text-2xl font-light">{g.name}</span>
                    {g.vip && <span className="border border-brass px-2 py-[2px] text-[10px] uppercase tracking-[0.16em]">VIP</span>}
                  </div>
                  <p className="mt-1 break-all text-sm text-muted">{[g.email, g.phone].filter(Boolean).join(' · ') || 'No contact details'}</p>
                </div>
                <div className="text-sm text-muted">
                  {g.stays === 0 ? 'No stays yet' : `${g.stays} stay${g.stays === 1 ? '' : 's'}`}
                  {g.nextStay ? <> · next <span className="text-ink">{shortDate(g.nextStay)}</span></> : g.lastStay ? <> · last {shortDate(g.lastStay)}</> : null}
                </div>
                {g.tags.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {g.tags.map((t) => <span key={t} className="bg-bg px-2 py-1 text-[11px] uppercase tracking-[0.14em] text-muted">{t}</span>)}
                  </div>
                )}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
