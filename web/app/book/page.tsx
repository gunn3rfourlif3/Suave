'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Field, Notice } from '@/components/ui';
import { useBrand } from '@/components/brand-provider';
import Seal from '@/components/seal';
import { brandKeyFromHost } from '@/lib/brand-shared';
import { describeBeds, Bed } from '@/lib/beds';
import { isoAdd, mealPlanLabel, rand, shortDate } from '@/lib/rates';
import { Booked, bookingSite, CancellationStep, Offer, PublicRate, Search, Site, SiteAnswer } from '@/lib/booking';

type Party = { checkIn: string; checkOut: string; adults: number; children: number };
type Choice = { offer: Offer; rate: PublicRate };

/** The same address with the property named; keeps a back-office preview's ?site=. Only rendered after mount. */
function choose(slug: string): string {
  const q = new URLSearchParams(window.location.search);
  q.set('property', slug);
  return `?${q.toString()}`;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The quote engine's steps in words; a non-refundable rate is one step of 100% from booking. */
function cancellationLines(steps: CancellationStep[]): string[] {
  if (!steps.length) return ['Free cancellation.'];
  return steps.map((s, i) => {
    const when = s.from ? `From ${shortDate(s.from)}` : i === 0 ? 'From booking' : 'Then';
    return s.chargePercent === 0 ? `${when}: free cancellation.` : `${when}: ${s.chargePercent}% of the stay (${rand(s.chargeCents)}) is charged.`;
  });
}

/** What the guest will be asked for on the next page, worked out as the API will (booking.rules paymentAsk). */
function dueNow(site: Site, totalCents: number): { label: string; cents: number; held: boolean } {
  if (site.payment === 'full') return { label: 'Paid now', cents: totalCents, held: false };
  if (site.payment === 'deposit' && site.depositPercent && site.depositPercent > 0) {
    return { label: `Deposit now (${site.depositPercent}%)`, cents: Math.round((totalCents * site.depositPercent) / 100), held: false };
  }
  return { label: 'Held on your card', cents: totalCents, held: true };
}

function newKey(): string {
  try { return crypto.randomUUID(); } catch {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
    });
  }
}

/**
 * The property's own booking site: search, choose a room and rate, give the
 * guest's details, then pay on the payment page, which confirms the booking.
 * Served at /book, and at / on a booking host (middleware.ts). No session and
 * no Suave chrome: it is the property's page, in the property's name.
 */
export default function BookPage() {
  const brand = useBrand();
  const [key, setKey] = useState<string | null>(null);
  const [property, setProperty] = useState<string | null>(null);
  const [answer, setAnswer] = useState<SiteAnswer | null>(null);
  const [err, setErr] = useState('');
  const [party, setParty] = useState<Party | null>(null);
  const [result, setResult] = useState<Search | null>(null);
  const [searching, setSearching] = useState(false);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [booked, setBooked] = useState<Booked | null>(null);
  const resultsRef = useRef<HTMLDivElement>(null);

  // The address bar decides the site: ?site= for previews from the back office, else the host.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const k = q.get('site') || brandKeyFromHost(window.location.host);
    const p = q.get('property');
    setKey(k);
    setProperty(p);
    bookingSite.site(k, p).then(setAnswer).catch((e) => setErr(e.status === 404 ? 'There is no booking site here.' : e.message));
  }, []);

  const site = answer && !('choose' in answer) ? answer : null;

  useEffect(() => {
    if (!site || party) return;
    const q = new URLSearchParams(window.location.search);
    const start = isoAdd(site.property.today, Math.max(site.minLeadDays, 7));
    const checkIn = q.get('checkIn') ?? start;
    setParty({
      checkIn, checkOut: q.get('checkOut') ?? isoAdd(checkIn, 2),
      adults: Number(q.get('adults')) || 2, children: Number(q.get('children')) || 0,
    });
    if (q.get('checkIn') && q.get('checkOut')) setTimeout(() => document.getElementById('search-submit')?.click(), 0);
  }, [site, party]);

  const search = useCallback(async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!key || !party) return;
    setSearching(true); setErr(''); setChoice(null);
    try {
      const r = await bookingSite.search(key, property, party);
      setResult(r);
      // Shareable: the address carries the search.
      const q = new URLSearchParams(window.location.search);
      for (const [k, v] of Object.entries(party)) q.set(k, String(v));
      window.history.replaceState(null, '', `${window.location.pathname}?${q.toString()}`);
      setTimeout(() => resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
    } catch (e: any) { setErr(e.message); } finally { setSearching(false); }
  }, [key, property, party]);

  const style = useMemo(() => (site?.brandColor ? ({ ['--brand' as any]: site.brandColor } as React.CSSProperties) : undefined), [site?.brandColor]);
  const name = site?.property.name ?? brand.name;

  return (
    <div className="min-h-screen bg-bg text-ink" style={style}>
      <header className="bg-brand text-onbrand">
        <div className="mx-auto flex h-bar max-w-6xl items-center gap-3 px-4 sm:px-page">
          {brand.logo.inverseUrl ? (
            <img src={brand.logo.inverseUrl} alt={name} className="h-9 w-auto" />
          ) : (
            <>
              <Seal size={34} />
              <span className="truncate font-display text-xl font-light uppercase tracking-wordmark sm:text-2xl">{name}</span>
            </>
          )}
          {site?.property.place && <span className="ml-auto hidden text-sm font-light text-sand sm:inline">{site.property.place}</span>}
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 pb-24 pt-10 sm:px-page sm:pt-14">
        {err && <div className="mb-8"><Notice>{err}</Notice></div>}
        {!answer && !err && <p className="text-sm text-muted">One moment…</p>}

        {answer && 'choose' in answer && (
          <section>
            <h1 className="font-display text-5xl font-light">Where would you like to stay?</h1>
            <ul className="mt-10 grid gap-4 sm:grid-cols-2">
              {answer.choose.map((c) => (
                <li key={c.slug}>
                  <a href={choose(c.slug)} className="card block p-8 transition hover:border-ink">
                    <span className="font-display text-3xl font-light">{c.name}</span>
                  </a>
                </li>
              ))}
            </ul>
          </section>
        )}

        {site && booked && <Confirmation site={site} booked={booked} />}

        {site && !booked && (
          <>
            <section className="max-w-3xl">
              <h1 className="font-display text-5xl font-light leading-[1.05] sm:text-6xl">
                {site.headline ?? <>Stay at <em className="italic">{site.property.name}</em></>}
              </h1>
              {(site.intro ?? site.property.description) && (
                <p className="mt-6 whitespace-pre-line text-[17px] font-light leading-relaxed text-muted">{site.intro ?? site.property.description}</p>
              )}
            </section>

            {party && !choice && (
              <form onSubmit={search} className="card mt-12 grid gap-5 p-6 sm:grid-cols-2 sm:p-8 lg:grid-cols-[1fr_1fr_auto_auto_auto] lg:items-end">
                <Field label="Arrive" htmlFor="b-in">
                  <input id="b-in" type="date" className="input" required min={site.property.today} value={party.checkIn}
                    onChange={(e) => {
                      const checkIn = e.target.value;
                      setParty({ ...party, checkIn, checkOut: party.checkOut > checkIn ? party.checkOut : isoAdd(checkIn, 1) });
                    }} />
                </Field>
                <Field label="Leave" htmlFor="b-out">
                  <input id="b-out" type="date" className="input" required min={party.checkIn ? isoAdd(party.checkIn, 1) : undefined}
                    value={party.checkOut} onChange={(e) => setParty({ ...party, checkOut: e.target.value })} />
                </Field>
                <Field label="Adults" htmlFor="b-ad">
                  <select id="b-ad" className="input" value={party.adults} onChange={(e) => setParty({ ...party, adults: Number(e.target.value) })}>
                    {Array.from({ length: 8 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
                  </select>
                </Field>
                <Field label="Children" htmlFor="b-ch">
                  <select id="b-ch" className="input" value={party.children} onChange={(e) => setParty({ ...party, children: Number(e.target.value) })}>
                    {Array.from({ length: 7 }, (_, i) => i).map((n) => <option key={n} value={n}>{n}</option>)}
                  </select>
                </Field>
                <Button id="search-submit" type="submit" loading={searching} className="sm:col-span-2 lg:col-span-1">Check availability</Button>
              </form>
            )}

            <div ref={resultsRef} className="scroll-mt-6">
              {result && !choice && <Results site={site} result={result} onChoose={(offer, rate) => { setChoice({ offer, rate }); window.scrollTo({ top: 0 }); }} />}
              {result && choice && key && (
                <Details site={site} siteKey={key} property={property} result={result} choice={choice}
                  onBack={() => setChoice(null)} onBooked={setBooked}
                  onPriceChanged={(totalCents) => setChoice({ ...choice, rate: { ...choice.rate, totalCents } })} />
              )}
            </div>

            <footer className="mt-24 border-t border-line pt-8 text-sm text-muted">
              <p>
                {site.property.name}
                {site.property.place && ` · ${site.property.place}`}
                {site.property.phone && <> · <a className="underline-offset-4 hover:underline" href={`tel:${site.property.phone}`}>{site.property.phone}</a></>}
                {site.property.email && <> · <a className="underline-offset-4 hover:underline" href={`mailto:${site.property.email}`}>{site.property.email}</a></>}
              </p>
              <p className="mt-2">Check-in from {site.property.checkInTime}, check-out by {site.property.checkOutTime}. Prices in rand, VAT included.</p>
            </footer>
          </>
        )}
      </main>
    </div>
  );
}

function Results({ site, result, onChoose }: { site: Site; result: Search; onChoose: (o: Offer, r: PublicRate) => void }) {
  if (result.problems.length) return <div className="mt-10 space-y-3">{result.problems.map((p) => <Notice key={p} tone="info">{p}</Notice>)}</div>;
  const any = result.offers.some((o) => o.rates.length);
  return (
    <section className="mt-14" aria-labelledby="results-h">
      <h2 id="results-h" className="font-display text-4xl font-light">
        {shortDate(result.checkIn)} to {shortDate(result.checkOut)}
        <span className="ml-3 text-2xl italic text-muted">{plural(result.nights, 'night')}, {plural(result.adults, 'adult')}{result.children ? `, ${plural(result.children, 'child', 'children')}` : ''}</span>
      </h2>
      {!any && <div className="mt-6"><Notice tone="info">Nothing is free for those dates. Try other nights, or get in touch and we will see what we can do.</Notice></div>}
      <ul className="mt-8 space-y-5">
        {result.offers.map((o) => (
          <li key={o.id} className={`card p-6 sm:p-8 ${o.rates.length ? '' : 'opacity-70'}`}>
            <div className="flex flex-wrap items-baseline justify-between gap-3">
              <h3 className="font-display text-3xl font-light">{o.name}</h3>
              {o.rates.length > 0 && o.roomsLeft === 1 && <span className="text-sm text-clay">The last one for these nights</span>}
            </div>
            <p className="mt-2 text-sm text-muted">
              {[`Sleeps ${o.maxOccupancy}`, describeBeds(o.beds as Bed[]), o.sizeSqm ? `${o.sizeSqm} m²` : null].filter(Boolean).join(' · ')}
            </p>
            {o.description && <p className="mt-4 max-w-3xl text-[15px] leading-relaxed">{o.description}</p>}
            {o.amenities.length > 0 && <p className="mt-3 text-sm text-muted">{o.amenities.join(' · ')}</p>}
            {o.reason && <p className="mt-5 text-sm italic text-muted">{o.reason}</p>}
            {o.rates.length > 0 && (
              <ul className="mt-6 divide-y divide-line border-t border-line">
                {o.rates.map((r) => (
                  <li key={r.ratePlanId} className="flex flex-wrap items-center justify-between gap-4 py-5">
                    <div>
                      <p className="text-[15px] font-medium">{r.ratePlan}</p>
                      <p className="mt-1 text-sm text-muted">
                        {[r.mealPlan ? mealPlanLabel(r.mealPlan) : null, r.policy].filter(Boolean).join(' · ')}
                      </p>
                    </div>
                    <div className="flex items-center gap-6">
                      <div className="text-right">
                        <p className="font-display text-3xl font-light">{rand(r.totalCents)}</p>
                        <p className="text-xs text-muted">
                          {rand(r.perNightCents)} a night{r.levyCents > 0 ? ', levy included' : ''}
                        </p>
                      </div>
                      <Button onClick={() => onChoose(o, r)}>Choose</Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
      {site.minLeadDays > 0 && <p className="mt-6 text-sm text-muted">Online bookings need {plural(site.minLeadDays, 'day')}’ notice.</p>}
    </section>
  );
}

function Details({ site, siteKey, property, result, choice, onBack, onBooked, onPriceChanged }: {
  site: Site; siteKey: string; property: string | null; result: Search; choice: Choice;
  onBack: () => void; onBooked: (b: Booked) => void; onPriceChanged: (totalCents: number) => void;
}) {
  const { offer, rate } = choice;
  const [form, setForm] = useState({ name: '', email: '', phone: '', notes: '', terms: false, marketing: false });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [notice, setNotice] = useState('');
  // One key per attempt: a double click or a retry after a dropped connection makes one booking.
  const requestKey = useRef(newKey());
  const pay = dueNow(site, rate.totalCents);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr(''); setNotice('');
    try {
      const b = await bookingSite.book(siteKey, property, {
        requestKey: requestKey.current, roomTypeId: offer.id, ratePlanId: rate.ratePlanId,
        checkIn: result.checkIn, checkOut: result.checkOut, adults: result.adults, children: result.children,
        expectedTotalCents: rate.totalCents, guestName: form.name.trim(), guestEmail: form.email.trim(), guestPhone: form.phone.trim(),
        notes: form.notes.trim() || undefined, acceptTerms: form.terms, marketingConsent: form.marketing,
      });
      if (b.payment?.payToken) {
        window.location.href = `/pay/${b.payment.payToken}`;
        return;
      }
      onBooked(b);
    } catch (e: any) {
      if (e.code === 'price_changed' && typeof e.totalCents === 'number') {
        onPriceChanged(e.totalCents);
        setNotice(`${e.message} The price is now ${rand(e.totalCents)}.`);
      } else setErr(e.message);
      // Refused, so nothing was made: the next press is a new attempt.
      requestKey.current = newKey();
    } finally { setBusy(false); }
  };

  return (
    <section className="mt-12 grid gap-10 lg:grid-cols-[1fr_380px]" aria-labelledby="details-h">
      <form onSubmit={submit} className="space-y-6">
        <button type="button" onClick={onBack} className="text-xs uppercase tracking-[0.18em] text-muted hover:text-ink">← Other rooms</button>
        <h2 id="details-h" className="font-display text-4xl font-light">Your details</h2>
        {notice && <Notice tone="info">{notice}</Notice>}
        {err && <Notice>{err}</Notice>}
        <div className="grid gap-5 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Field label="Full name" htmlFor="g-name">
              <input id="g-name" className="input" required maxLength={120} autoComplete="name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </Field>
          </div>
          <Field label="Email" htmlFor="g-email" hint="Your confirmation is sent here.">
            <input id="g-email" type="email" className="input" required maxLength={200} autoComplete="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          </Field>
          <Field label="Mobile" htmlFor="g-phone" hint="With the country code if you are not in South Africa.">
            <input id="g-phone" type="tel" className="input" required maxLength={32} autoComplete="tel" placeholder="082 555 0100" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Anything we should know" htmlFor="g-notes" hint="Arrival time, an occasion, a cot. Please do not share health details here.">
              <textarea id="g-notes" className="input min-h-[96px]" maxLength={2000} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
            </Field>
          </div>
        </div>

        {site.terms && (
          <details className="card p-5 text-sm">
            <summary className="cursor-pointer font-medium">Booking terms</summary>
            <p className="mt-3 whitespace-pre-line leading-relaxed text-muted">{site.terms}</p>
          </details>
        )}
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" className="mt-1" required checked={form.terms} onChange={(e) => setForm({ ...form, terms: e.target.checked })} />
          <span>I accept the {site.terms ? 'booking terms and the ' : ''}cancellation terms for this rate.</span>
        </label>
        <label className="flex items-start gap-3 text-sm text-muted">
          <input type="checkbox" className="mt-1" checked={form.marketing} onChange={(e) => setForm({ ...form, marketing: e.target.checked })} />
          <span>Send me news and offers from {site.property.name} by email. I can unsubscribe at any time.</span>
        </label>

        <Button type="submit" loading={busy}>Continue to payment</Button>
        <p className="text-xs leading-relaxed text-muted">
          Your room is held for {site.holdMinutes} minutes while you pay. Card details are entered on our payment provider’s secure form, never on this page.
        </p>
      </form>

      <aside className="card h-fit p-6 sm:p-8" aria-label="Your stay">
        <p className="text-[11px] uppercase tracking-[0.18em] text-muted">Your stay</p>
        <h3 className="mt-3 font-display text-3xl font-light">{offer.name}</h3>
        <p className="mt-1 text-sm text-muted">{rate.ratePlan}{rate.mealPlan ? ` · ${mealPlanLabel(rate.mealPlan)}` : ''}</p>
        <dl className="mt-6 space-y-3 text-sm">
          <Row k="Arrive" v={`${shortDate(result.checkIn)}, from ${site.property.checkInTime}`} />
          <Row k="Leave" v={`${shortDate(result.checkOut)}, by ${site.property.checkOutTime}`} />
          <Row k="Guests" v={[plural(result.adults, 'adult'), result.children ? plural(result.children, 'child', 'children') : null].filter(Boolean).join(', ')} />
          <div className="border-t border-line pt-3" />
          <Row k={`Accommodation, ${plural(rate.nights, 'night')}`} v={rand(rate.accommodationCents)} />
          {rate.levyCents > 0 && <Row k="Tourism levy" v={rand(rate.levyCents)} />}
          <div className="flex items-baseline justify-between border-t border-line pt-3">
            <dt className="font-medium">Total</dt>
            <dd className="font-display text-3xl font-light">{rand(rate.totalCents)}</dd>
          </div>
          <p className="text-xs text-muted">Includes VAT of {rand(rate.vatCents)}.</p>
          <div className="border-t border-line pt-3" />
          <Row k={pay.label} v={rand(pay.cents)} />
          {pay.held && <p className="text-xs leading-relaxed text-muted">Reserved on your card to guarantee the booking, not taken. You settle at the property.</p>}
        </dl>
        <div className="mt-6 border-t border-line pt-4 text-xs leading-relaxed text-muted">
          <p className="font-medium text-ink">Cancellation</p>
          <ul className="mt-2 space-y-1">{cancellationLines(rate.cancellation).map((l) => <li key={l}>{l}</li>)}</ul>
          {rate.noShowChargeCents > 0 && <p className="mt-1">If you do not arrive: {rand(rate.noShowChargeCents)}.</p>}
        </div>
      </aside>
    </section>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="text-muted">{k}</dt>
      <dd className="text-right">{v}</dd>
    </div>
  );
}

function Confirmation({ site, booked }: { site: Site; booked: Booked }) {
  const confirmed = booked.status === 'confirmed';
  return (
    <section className="card max-w-2xl p-8 sm:p-10">
      <p className="text-[11px] uppercase tracking-[0.18em] text-muted">Booking {booked.reference}</p>
      <h1 className="mt-3 font-display text-5xl font-light">{confirmed ? <>Thank you. <em className="italic">See you soon.</em></> : 'Your booking is being held'}</h1>
      <p className="mt-6 text-[15px] leading-relaxed">
        {booked.roomType}, {shortDate(booked.checkIn)} to {shortDate(booked.checkOut)}. Total {rand(booked.totalCents)}.
      </p>
      <p className="mt-4 text-sm leading-relaxed text-muted">
        {confirmed
          ? `Your confirmation is on its way by email. If anything changes, contact ${site.property.name}${site.property.phone ? ` on ${site.property.phone}` : ''}.`
          : `We have not received your payment yet. If you have paid, it can take a minute to arrive. Otherwise please contact ${site.property.name}.`}
      </p>
    </section>
  );
}
