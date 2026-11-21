'use client';
import { useEffect, useMemo, useState } from 'react';
import Drawer from './drawer';
import { Button, Field, Notice } from './ui';
import { PropertyDetail } from '@/lib/inventory';
import { QuoteResult, RatePlan, rand, rates } from '@/lib/rates';
import { NewReservation, Reservation, reservations, Source, SOURCES } from '@/lib/reservations';
import { addDays, daysBetween, longDate } from '@/lib/grid';

/**
 * Book a stay from an empty night on the grid. The price is quoted live as the
 * dates, room and party change, so the desk sees what the guest will pay, and
 * why a stay cannot be sold, before saving.
 */
export default function NewBookingPanel({
  property, plans, roomId: initialRoom, checkIn: initialIn, today, canOverride, onClose, onCreated,
}: {
  property: PropertyDetail; plans: RatePlan[]; roomId: string; checkIn: string; today: string; canOverride: boolean;
  onClose: () => void; onCreated: (r: Reservation) => void;
}) {
  const [roomId, setRoomId] = useState(initialRoom);
  const [ratePlanId, setRatePlanId] = useState(plans[0]?.id ?? '');
  const firstPlan = plans.find((p) => p.id === ratePlanId);
  const [checkIn, setCheckIn] = useState(initialIn);
  const [checkOut, setCheckOut] = useState(addDays(initialIn, Math.max(1, firstPlan?.minStay ?? 1)));
  const [adults, setAdults] = useState(2);
  const [children, setChildren] = useState(0);
  const [guestName, setGuestName] = useState('');
  const [guestEmail, setGuestEmail] = useState('');
  const [guestPhone, setGuestPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [source, setSource] = useState<Source>('phone');
  const [status, setStatus] = useState<NewReservation['status']>('confirmed');
  const [holdHours, setHoldHours] = useState(48);
  const [override, setOverride] = useState(false);
  // The property's own terms decide what is asked for by default.
  const [askDeposit, setAskDeposit] = useState((property.depositBps ?? 0) > 0);
  const [askGuarantee, setAskGuarantee] = useState(false);
  const [askHold, setAskHold] = useState(false);
  const [quote, setQuote] = useState<QuoteResult | null>(null);
  const [quoteErr, setQuoteErr] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const room = property.rooms.find((r) => r.id === roomId);
  const type = property.roomTypes.find((t) => t.id === room?.roomTypeId);
  const nights = daysBetween(checkIn, checkOut);

  // Keep check-out after check-in when the arrival moves.
  useEffect(() => { if (checkOut <= checkIn) setCheckOut(addDays(checkIn, 1)); }, [checkIn, checkOut]);

  useEffect(() => {
    setQuote(null); setQuoteErr('');
    if (!type || !ratePlanId || nights < 1) return;
    const t = setTimeout(() => {
      rates.quote({ roomTypeId: type.id, ratePlanId, checkIn, checkOut, adults, children })
        .then((r) => setQuote(r.quotes[0] ?? null)).catch((e) => setQuoteErr(e.message));
    }, 250);
    return () => clearTimeout(t);
  }, [type, ratePlanId, checkIn, checkOut, adults, children, nights]);

  const blocked = !!quote && !quote.available && status !== 'enquiry' && !override;
  const roomsByType = useMemo(() => property.roomTypes.map((t) => ({ t, rooms: property.rooms.filter((r) => r.roomTypeId === t.id) })), [property]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(''); setBusy(true);
    try {
      const r = await reservations.create({
        roomId, ratePlanId: ratePlanId || undefined, checkIn, checkOut, adults, children, guestName: guestName.trim(),
        guestEmail: guestEmail.trim() || null, guestPhone: guestPhone.trim() || null, notes: notes.trim() || null, source, status,
        ...(status === 'hold' ? { holdHours } : {}), ...(override ? { override: true } : {}),
        ...(status !== 'enquiry' ? { payments: [
          ...(askDeposit && (property.depositBps ?? 0) > 0 ? ['deposit' as const] : []),
          ...(askGuarantee ? ['guarantee' as const] : []),
          ...(askHold && (property.damageHoldCents ?? 0) > 0 ? ['damage_hold' as const] : []),
        ] } : {}),
      });
      onCreated(r);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  return (
    <Drawer kicker="New booking" title={<>{room?.name ?? 'Room'}, <em>{longDate(checkIn)}</em></>} onClose={onClose}>
      <form onSubmit={submit} className="space-y-6">
        {err && <Notice>{err}</Notice>}
        <div className="grid grid-cols-2 gap-4">
          <Field label="Arrive" htmlFor="nb-in"><input id="nb-in" type="date" min={today} className="input" value={checkIn} onChange={(e) => setCheckIn(e.target.value)} required /></Field>
          <Field label="Leave" htmlFor="nb-out"><input id="nb-out" type="date" min={addDays(checkIn, 1)} className="input" value={checkOut} onChange={(e) => setCheckOut(e.target.value)} required /></Field>
        </div>
        <Field label="Room" htmlFor="nb-room">
          <select id="nb-room" className="input" value={roomId} onChange={(e) => setRoomId(e.target.value)}>
            {roomsByType.map(({ t, rooms }) => (
              <optgroup key={t.id} label={t.name}>
                {rooms.map((r) => <option key={r.id} value={r.id} disabled={!r.active}>{r.name}{r.active ? '' : ' (off sale)'}</option>)}
              </optgroup>
            ))}
          </select>
        </Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Adults" htmlFor="nb-ad"><input id="nb-ad" type="number" min={1} max={type?.maxOccupancy ?? 30} className="input" value={adults} onChange={(e) => setAdults(Math.max(1, Number(e.target.value) || 1))} /></Field>
          <Field label="Children" htmlFor="nb-ch"><input id="nb-ch" type="number" min={0} max={30} className="input" value={children} onChange={(e) => setChildren(Math.max(0, Number(e.target.value) || 0))} /></Field>
        </div>
        <Field label="Rate plan" htmlFor="nb-plan">
          <select id="nb-plan" className="input" value={ratePlanId} onChange={(e) => setRatePlanId(e.target.value)}>
            {plans.length === 0 && <option value="">No rate plans on sale</option>}
            {plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Field>

        <div className="border border-line bg-bg p-5" aria-live="polite">
          {!ratePlanId && <p className="text-sm text-muted">Add a rate plan on the Rates page to price bookings.</p>}
          {quoteErr && <p className="text-sm text-clay">{quoteErr}</p>}
          {ratePlanId && !quote && !quoteErr && <p className="text-sm text-muted">Pricing…</p>}
          {quote && (
            <>
              <p className="text-[11px] uppercase tracking-[0.18em] text-muted">{nights} night{nights === 1 ? '' : 's'} · {quote.ratePlan}</p>
              <p className="mt-1 font-display text-4xl font-light">{rand(quote.totalCents)}</p>
              <p className="mt-1 text-xs text-muted">incl. VAT {rand(quote.vatCents)}{quote.levyCents ? ` · tourism levy ${rand(quote.levyCents)}` : ''}</p>
              {quote.problems.length > 0 && <ul className="mt-3 space-y-1 text-sm text-clay">{quote.problems.map((p) => <li key={p}>{p}</li>)}</ul>}
              {quote.problems.length > 0 && canOverride && status !== 'enquiry' && (
                <label className="mt-3 flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={override} onChange={(e) => setOverride(e.target.checked)} /> Sell anyway (owner or manager)
                </label>
              )}
            </>
          )}
        </div>

        <Field label="Guest name" htmlFor="nb-name"><input id="nb-name" className="input" value={guestName} onChange={(e) => setGuestName(e.target.value)} required maxLength={120} autoFocus /></Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Email" htmlFor="nb-email"><input id="nb-email" type="email" className="input" value={guestEmail} onChange={(e) => setGuestEmail(e.target.value)} /></Field>
          <Field label="Phone" htmlFor="nb-phone"><input id="nb-phone" type="tel" className="input" value={guestPhone} onChange={(e) => setGuestPhone(e.target.value)} placeholder="082 …" /></Field>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Booking is" htmlFor="nb-status">
            <select id="nb-status" className="input" value={status} onChange={(e) => setStatus(e.target.value as NewReservation['status'])}>
              <option value="confirmed">Confirmed</option>
              <option value="hold">Provisional (hold)</option>
              <option value="enquiry">An enquiry only</option>
            </select>
          </Field>
          <Field label="Came in by" htmlFor="nb-src">
            <select id="nb-src" className="input" value={source} onChange={(e) => setSource(e.target.value as Source)}>
              {SOURCES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
          </Field>
        </div>
        {status === 'hold' && (
          <Field label="Hold for (hours)" htmlFor="nb-hold" hint="The room is released by itself when the hold runs out.">
            <input id="nb-hold" type="number" min={1} max={336} className="input" value={holdHours} onChange={(e) => setHoldHours(Math.min(336, Math.max(1, Number(e.target.value) || 1)))} />
          </Field>
        )}
        {status === 'enquiry' && <p className="text-sm text-muted">An enquiry is pencilled in and does not hold the room.</p>}
        {status !== 'enquiry' && (
          <fieldset className="space-y-2">
            <legend className="text-[11px] font-medium uppercase tracking-[0.18em] text-muted">Ask the guest by card</legend>
            {(property.depositBps ?? 0) > 0 && (
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={askDeposit} onChange={(e) => setAskDeposit(e.target.checked)} />
                Deposit of {property.depositBps / 100}%{quote ? ` (${rand(Math.round((quote.totalCents * property.depositBps) / 10_000))})` : ''}
              </label>
            )}
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={askGuarantee} onChange={(e) => setAskGuarantee(e.target.checked)} />
              Card guarantee for the stay (held, not taken)
            </label>
            {(property.damageHoldCents ?? 0) > 0 && (
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={askHold} onChange={(e) => setAskHold(e.target.checked)} />
                Damage hold of {rand(property.damageHoldCents)} (held, not taken)
              </label>
            )}
            <p className="text-xs text-muted">Each makes a payment link to send the guest from the booking.</p>
          </fieldset>
        )}
        <Field label="Notes" htmlFor="nb-notes"><textarea id="nb-notes" className="input min-h-[80px]" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={4000} /></Field>
        <div className="flex gap-3">
          <Button type="submit" loading={busy} disabled={!guestName.trim() || nights < 1 || blocked}>Save booking</Button>
          <Button type="button" variant="quiet" onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </Drawer>
  );
}
