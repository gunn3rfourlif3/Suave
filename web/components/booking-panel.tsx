'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import Drawer from './drawer';
import FolioSection from './folio-section';
import PaymentsSection from './payments-section';
import MessagesSection from './messages-section';
import CheckoutPanel, { SettleOutcome } from './checkout-panel';
import type { SettleResult } from '@/lib/billing';
import { Button, Field, Notice } from './ui';
import { PropertyDetail } from '@/lib/inventory';
import { rand } from '@/lib/rates';
import { ReservationDetail, reservations, Source, SOURCES } from '@/lib/reservations';
import {
  ACTION_LABELS, isChangeable, ReservationStatus, STATUS_BAR, STATUS_LABELS, TRANSITIONS,
} from '@/lib/reservation-status';
import { addDays, daysBetween, longDate } from '@/lib/grid';

const when = (iso: string) =>
  new Intl.DateTimeFormat('en-ZA', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Africa/Johannesburg' }).format(new Date(iso));

/**
 * One booking: who, when, what it costs, what can happen next, and what has
 * happened so far. Every action reloads the booking from the API and tells
 * the grid to reload, so neither ever shows a change that did not stick.
 */
export default function BookingPanel({
  id, property, today, canOverride, onClose, onChanged,
}: { id: string; property: PropertyDetail; today: string; canOverride: boolean; onClose: () => void; onChanged: () => void }) {
  const [r, setR] = useState<ReservationDetail | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<'view' | 'stay' | 'guest' | 'cancel' | 'checkout'>('view');
  const [settled, setSettled] = useState<SettleResult | null>(null);
  // Bumped when card money moves, so the folio below reloads with it.
  const [moneyVersion, setMoneyVersion] = useState(0);
  const [warnings, setWarnings] = useState<string[]>([]);

  const load = useCallback(() => reservations.get(id).then(setR).catch((e) => setErr(e.message)), [id]);
  useEffect(() => { setMode('view'); setErr(''); setSettled(null); load(); }, [load]);

  const run = async (fn: () => Promise<ReservationDetail & { warnings?: string[] }>) => {
    setErr(''); setWarnings([]); setBusy(true);
    try {
      const next = await fn();
      setR(next); setWarnings(next.warnings ?? []); setMode('view'); setMoneyVersion((n) => n + 1); onChanged();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  if (!r) return <Drawer title="Booking" onClose={onClose}>{err ? <Notice>{err}</Notice> : <p className="text-sm text-muted">Loading…</p>}</Drawer>;

  const nights = daysBetween(r.checkIn, r.checkOut);
  const next = TRANSITIONS[r.status].filter((s) => s !== 'cancelled');

  return (
    <Drawer kicker={`${r.reference} · ${r.roomName}`} title={r.guestName} onClose={onClose}>
      {err && <Notice>{err}</Notice>}
      {warnings.map((w) => <Notice key={w}>{w}</Notice>)}
      <div className="flex flex-wrap items-center gap-3">
        <span className={`px-3 py-1 text-[11px] uppercase tracking-[0.16em] ${STATUS_BAR[r.status]}`}>{STATUS_LABELS[r.status]}</span>
        {r.status === 'hold' && r.holdExpiresAt && <span className="text-sm text-muted">until {when(r.holdExpiresAt)}</span>}
        {r.status === 'cancelled' && r.cancellationReason && <span className="text-sm text-muted">{r.cancellationReason}</span>}
        {r.guestVip && <span className="border border-brass px-3 py-1 text-[11px] uppercase tracking-[0.16em] text-ink">VIP</span>}
        {r.guestId && <Link href={`/guests/${r.guestId}`} className="ml-auto text-[13px] uppercase tracking-[0.16em] text-muted underline-offset-4 hover:text-ink hover:underline">Guest profile</Link>}
      </div>

      <dl className="grid grid-cols-2 gap-x-6 gap-y-4 border-y border-line py-5 text-sm">
        <div><dt className="text-[11px] uppercase tracking-[0.16em] text-muted">Arrive</dt><dd className="mt-1 font-display text-xl font-light">{longDate(r.checkIn)}</dd></div>
        <div><dt className="text-[11px] uppercase tracking-[0.16em] text-muted">Leave</dt><dd className="mt-1 font-display text-xl font-light">{longDate(r.checkOut)}</dd></div>
        <div><dt className="text-[11px] uppercase tracking-[0.16em] text-muted">Stay</dt><dd className="mt-1">{nights} night{nights === 1 ? '' : 's'} · {r.adults} adult{r.adults === 1 ? '' : 's'}{r.children ? `, ${r.children} child${r.children === 1 ? '' : 'ren'}` : ''}</dd></div>
        <div><dt className="text-[11px] uppercase tracking-[0.16em] text-muted">Room</dt><dd className="mt-1">{r.roomName} · {r.roomTypeName}</dd></div>
        <div><dt className="text-[11px] uppercase tracking-[0.16em] text-muted">Total</dt><dd className="mt-1 font-display text-2xl font-light">{rand(r.totalCents)}</dd></div>
        <div><dt className="text-[11px] uppercase tracking-[0.16em] text-muted">Rate</dt><dd className="mt-1">{r.ratePlanName ?? 'Set by hand'}</dd></div>
        {(r.guestEmail || r.guestPhone) && (
          <div className="col-span-2"><dt className="text-[11px] uppercase tracking-[0.16em] text-muted">Contact</dt>
            <dd className="mt-1 break-words">{[r.guestEmail, r.guestPhone].filter(Boolean).join(' · ')}</dd></div>
        )}
        {r.notes && <div className="col-span-2"><dt className="text-[11px] uppercase tracking-[0.16em] text-muted">Notes</dt><dd className="mt-1 whitespace-pre-line">{r.notes}</dd></div>}
      </dl>

      {mode === 'view' && (
        <div className="flex flex-wrap gap-3">
          {/* Departure goes through checkout, which charges, takes payment and settles the folio in one step. */}
          {next.map((to) => (
            <Button key={to} disabled={busy} variant={to === 'confirmed' || to === 'checked_in' || to === 'checked_out' ? 'primary' : 'quiet'}
              title={to === 'checked_in' && today < r.checkIn ? `Arrival is ${longDate(r.checkIn)}` : undefined}
              onClick={() => (to === 'checked_out' ? setMode('checkout') : run(() => reservations.status(r.id, to)))}>
              {ACTION_LABELS[to]}
            </Button>
          ))}
          {isChangeable(r.status) && <Button variant="quiet" onClick={() => setMode('stay')}>Change stay</Button>}
          <Button variant="quiet" onClick={() => setMode('guest')}>Edit guest</Button>
          {TRANSITIONS[r.status].includes('cancelled') && <Button variant="quiet" onClick={() => setMode('cancel')}>Cancel booking</Button>}
        </div>
      )}

      {settled && <SettleOutcome r={settled} />}
      {mode === 'checkout' && <CheckoutPanel reservationId={r.id} canManageMoney={canOverride} onBack={() => setMode('view')}
        onDone={(res) => { setSettled(res); setMode('view'); setMoneyVersion((n) => n + 1); load(); onChanged(); }} />}
      {mode === 'cancel' && <CancelForm busy={busy} canKeepHolds={canOverride} onBack={() => setMode('view')}
        onCancel={(reason, releaseHolds) => run(() => reservations.status(r.id, 'cancelled', { reason, releaseHolds }))} />}
      {mode === 'stay' && <StayForm r={r} property={property} today={today} canOverride={canOverride} busy={busy} onBack={() => setMode('view')}
        onSave={(b) => run(() => reservations.change(r.id, b))} />}
      {mode === 'guest' && <GuestForm r={r} busy={busy} onBack={() => setMode('view')} onSave={(b) => run(() => reservations.update(r.id, b))} />}

      {r.quote && r.quote.cancellation?.length > 0 && !['cancelled', 'no_show', 'checked_out'].includes(r.status) && (
        <section>
          <h3 className="text-[11px] uppercase tracking-[0.18em] text-muted">If cancelled</h3>
          <ul className="mt-2 space-y-1 text-sm">
            {r.quote.cancellation.map((c, i) => (
              <li key={i}>{c.from ? `From ${longDate(c.from)}` : 'From booking'}: {c.chargeCents ? rand(c.chargeCents) : 'free'}</li>
            ))}
          </ul>
        </section>
      )}

      {/* canOverride is owner-or-manager: the same people who may refund and reverse. */}
      <PaymentsSection key={`pay-${r.id}-${r.status}`} reservationId={r.id} canManageMoney={canOverride} onMoneyMoved={() => setMoneyVersion((n) => n + 1)} />
      <FolioSection key={`${r.id}-${r.status}-${moneyVersion}`} reservationId={r.id} canManageMoney={canOverride} />
      <MessagesSection key={`msg-${r.id}-${r.status}`} reservationId={r.id} hasGuest={!!r.guestId} />

      <section>
        <h3 className="text-[11px] uppercase tracking-[0.18em] text-muted">History</h3>
        <ol className="mt-2 divide-y divide-line border-t border-line text-sm">
          {r.events.map((ev, i) => (
            <li key={i} className="py-2">
              <span className="text-muted">{when(ev.at)}</span>{' '}
              {ev.kind === 'status'
                ? <>{ev.fromStatus ? `${STATUS_LABELS[ev.fromStatus as ReservationStatus]} → ` : 'Created as '}{STATUS_LABELS[ev.toStatus as ReservationStatus]}</>
                : 'Changed'}
              {ev.note && <span className="text-muted">: {ev.note}</span>}
              {ev.actor && <span className="text-muted"> · {ev.actor}</span>}
            </li>
          ))}
        </ol>
      </section>
    </Drawer>
  );
}

function CancelForm({ busy, canKeepHolds, onBack, onCancel }: {
  busy: boolean; canKeepHolds: boolean; onBack: () => void; onCancel: (reason: string, releaseHolds: boolean) => void;
}) {
  const [reason, setReason] = useState('');
  const [release, setRelease] = useState(true);
  return (
    <form onSubmit={(e) => { e.preventDefault(); onCancel(reason.trim(), release); }} className="space-y-4 border border-line p-5">
      <Field label="Why is it cancelled?" htmlFor="bc-reason" hint="Kept on the booking's history.">
        <input id="bc-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} autoFocus />
      </Field>
      <p className="text-sm text-muted">The room is released at once, and unused payment links close. Any cancellation charge is listed under “If cancelled”.</p>
      {canKeepHolds && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={release} onChange={(e) => setRelease(e.target.checked)} />
          Release card holds (untick to keep a guarantee and charge a cancellation fee)
        </label>
      )}
      <div className="flex gap-3">
        <Button type="submit" loading={busy}>Cancel booking</Button>
        <Button type="button" variant="quiet" onClick={onBack}>Keep it</Button>
      </div>
    </form>
  );
}

function StayForm({ r, property, today, canOverride, busy, onBack, onSave }: {
  r: ReservationDetail; property: PropertyDetail; today: string; canOverride: boolean; busy: boolean; onBack: () => void;
  onSave: (b: { roomId: string; checkIn: string; checkOut: string; adults: number; children: number; keepPrice?: boolean; override?: boolean }) => void;
}) {
  const [roomId, setRoomId] = useState(r.roomId);
  const [checkIn, setCheckIn] = useState(r.checkIn);
  const [checkOut, setCheckOut] = useState(r.checkOut);
  const [adults, setAdults] = useState(r.adults);
  const [children, setChildren] = useState(r.children);
  const [keepPrice, setKeepPrice] = useState(false);
  const [override, setOverride] = useState(false);
  const inHouse = r.status === 'checked_in';
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSave({ roomId, checkIn, checkOut, adults, children, ...(keepPrice ? { keepPrice } : {}), ...(override ? { override } : {}) }); }}
      className="space-y-4 border border-line p-5">
      <div className="grid grid-cols-2 gap-4">
        <Field label="Arrive" htmlFor="bs-in" hint={inHouse ? 'The guest is in house.' : undefined}>
          <input id="bs-in" type="date" className="input" value={checkIn} min={inHouse ? undefined : today} disabled={inHouse}
            onChange={(e) => { const d = daysBetween(checkIn, checkOut); setCheckIn(e.target.value); setCheckOut(addDays(e.target.value, d)); }} />
        </Field>
        <Field label="Leave" htmlFor="bs-out"><input id="bs-out" type="date" className="input" value={checkOut} min={addDays(checkIn, 1)} onChange={(e) => setCheckOut(e.target.value)} /></Field>
      </div>
      <Field label="Room" htmlFor="bs-room">
        <select id="bs-room" className="input" value={roomId} onChange={(e) => setRoomId(e.target.value)}>
          {property.roomTypes.map((t) => (
            <optgroup key={t.id} label={t.name}>
              {property.rooms.filter((x) => x.roomTypeId === t.id).map((x) => <option key={x.id} value={x.id} disabled={!x.active && x.id !== r.roomId}>{x.name}</option>)}
            </optgroup>
          ))}
        </select>
      </Field>
      <div className="grid grid-cols-2 gap-4">
        <Field label="Adults" htmlFor="bs-ad"><input id="bs-ad" type="number" min={1} max={30} className="input" value={adults} onChange={(e) => setAdults(Math.max(1, Number(e.target.value) || 1))} /></Field>
        <Field label="Children" htmlFor="bs-ch"><input id="bs-ch" type="number" min={0} max={30} className="input" value={children} onChange={(e) => setChildren(Math.max(0, Number(e.target.value) || 0))} /></Field>
      </div>
      <p className="text-sm text-muted">A new room type, new nights or a different party are priced again on the booking&rsquo;s rate plan.</p>
      {canOverride && (
        <div className="space-y-2 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" checked={keepPrice} onChange={(e) => setKeepPrice(e.target.checked)} /> Keep the price as sold</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={override} onChange={(e) => setOverride(e.target.checked)} /> Override rate restrictions</label>
        </div>
      )}
      <div className="flex gap-3">
        <Button type="submit" loading={busy} disabled={checkOut <= checkIn}>Save changes</Button>
        <Button type="button" variant="quiet" onClick={onBack}>Back</Button>
      </div>
    </form>
  );
}

function GuestForm({ r, busy, onBack, onSave }: {
  r: ReservationDetail; busy: boolean; onBack: () => void;
  onSave: (b: { guestName: string; guestEmail: string | null; guestPhone: string | null; notes: string | null; source: Source }) => void;
}) {
  const [guestName, setGuestName] = useState(r.guestName);
  const [guestEmail, setGuestEmail] = useState(r.guestEmail ?? '');
  const [guestPhone, setGuestPhone] = useState(r.guestPhone ?? '');
  const [notes, setNotes] = useState(r.notes ?? '');
  const [source, setSource] = useState<Source>(r.source);
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSave({ guestName: guestName.trim(), guestEmail: guestEmail.trim() || null, guestPhone: guestPhone.trim() || null, notes: notes.trim() || null, source }); }}
      className="space-y-4 border border-line p-5">
      <Field label="Guest name" htmlFor="bg-name"><input id="bg-name" className="input" value={guestName} onChange={(e) => setGuestName(e.target.value)} required maxLength={120} /></Field>
      <div className="grid grid-cols-2 gap-4">
        <Field label="Email" htmlFor="bg-email"><input id="bg-email" type="email" className="input" value={guestEmail} onChange={(e) => setGuestEmail(e.target.value)} /></Field>
        <Field label="Phone" htmlFor="bg-phone"><input id="bg-phone" type="tel" className="input" value={guestPhone} onChange={(e) => setGuestPhone(e.target.value)} /></Field>
      </div>
      <Field label="Came in by" htmlFor="bg-src">
        <select id="bg-src" className="input" value={source} onChange={(e) => setSource(e.target.value as Source)}>
          {SOURCES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
        </select>
      </Field>
      <Field label="Notes" htmlFor="bg-notes"><textarea id="bg-notes" className="input min-h-[80px]" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={4000} /></Field>
      <div className="flex gap-3">
        <Button type="submit" loading={busy} disabled={!guestName.trim()}>Save guest</Button>
        <Button type="button" variant="quiet" onClick={onBack}>Back</Button>
      </div>
    </form>
  );
}
