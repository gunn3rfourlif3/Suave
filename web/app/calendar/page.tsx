'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Notice } from '@/components/ui';
import BookingPanel from '@/components/booking-panel';
import NewBookingPanel from '@/components/new-booking-panel';
import { canEditInventory, inventory, PropertyDetail, PropertySummary } from '@/lib/inventory';
import { RatePlan, rates } from '@/lib/rates';
import { Reservation, reservations } from '@/lib/reservations';
import { ACTIVE_STATUSES, STATUS_BAR as BAR, STATUS_LABELS } from '@/lib/reservation-status';
import {
  addDays, dayLabel, days, daysBetween, lanes, longDate, mondayOf, monthLabel, shifted, span, todayIn, weekday,
} from '@/lib/grid';

const LANE_PX = 40;
const LABEL_PX = 168;

type Panel = { kind: 'new'; roomId: string; checkIn: string } | { kind: 'view'; id: string } | null;
interface PendingMove { r: Reservation; roomId: string; checkIn: string; checkOut: string }

/**
 * The week grid: rooms down, nights across. Click an empty night to book it,
 * click a stay to open it, drag a stay to move it. The grid shows what the
 * API holds after every change; it never assumes a move worked.
 */
export default function CalendarPage() {
  const [properties, setProperties] = useState<PropertySummary[] | null>(null);
  const [propertyId, setPropertyId] = useState('');
  const [property, setProperty] = useState<PropertyDetail | null>(null);
  const [plans, setPlans] = useState<RatePlan[]>([]);
  const [start, setStart] = useState('');
  const [nights, setNights] = useState(7);
  const [list, setList] = useState<Reservation[]>([]);
  const [showCancelled, setShowCancelled] = useState(false);
  const [panel, setPanel] = useState<Panel>(null);
  const [move, setMove] = useState<PendingMove | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [canSetPrice, setCanSetPrice] = useState(false);
  const drag = useRef<{ r: Reservation; grabOffset: number } | null>(null);

  const today = property ? todayIn(property.timezone) : todayIn('Africa/Johannesburg');

  useEffect(() => {
    setCanSetPrice(canEditInventory());
    inventory.properties().then((ps) => {
      setProperties(ps);
      const first = ps.find((p) => p.status === 'active') ?? ps[0];
      if (first) setPropertyId(first.id);
    }).catch((e) => setErr(e.message));
  }, []);

  useEffect(() => {
    if (!propertyId) return;
    inventory.property(propertyId).then((p) => {
      setProperty(p);
      setStart((s) => s || mondayOf(todayIn(p.timezone)));
    }).catch((e) => setErr(e.message));
    rates.bundle(propertyId).then((b) => setPlans(b.plans.filter((p) => p.active))).catch(() => setPlans([]));
  }, [propertyId]);

  // Today's "New reservation" lands here with ?new=1: open the booking panel on the first room, from today.
  useEffect(() => {
    if (!property || typeof window === 'undefined') return;
    const q = new URLSearchParams(window.location.search);
    if (q.get('new') !== '1') return;
    const room = property.rooms.find((r) => r.active) ?? property.rooms[0];
    if (room) setPanel({ kind: 'new', roomId: room.id, checkIn: todayIn(property.timezone) });
    window.history.replaceState(null, '', window.location.pathname);
  }, [property]);

  const load = useCallback(async () => {
    if (!propertyId || !start) return;
    try {
      setList(await reservations.list(propertyId, start, addDays(start, nights), showCancelled));
    } catch (e: any) { setErr(e.message); }
  }, [propertyId, start, nights, showCancelled]);
  useEffect(() => { load(); }, [load]);

  const cols = useMemo(() => (start ? days(start, nights) : []), [start, nights]);
  const rooms = useMemo(() => {
    if (!property) return [];
    const order = new Map(property.roomTypes.map((t, i) => [t.id, i]));
    return [...property.rooms].sort((a, b) => (order.get(a.roomTypeId) ?? 0) - (order.get(b.roomTypeId) ?? 0) || a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  }, [property]);
  const byRoom = useMemo(() => {
    const m = new Map<string, Reservation[]>();
    for (const r of list) m.set(r.roomId, [...(m.get(r.roomId) ?? []), r]);
    return m;
  }, [list]);

  const confirmMove = async (keepPrice: boolean) => {
    if (!move) return;
    setBusy(true); setErr('');
    try {
      await reservations.change(move.r.id, { roomId: move.roomId, checkIn: move.checkIn, checkOut: move.checkOut, keepPrice });
      setMove(null);
    } catch (e: any) { setErr(e.message); setMove(null); } finally { setBusy(false); await load(); }
  };

  const onDrop = (roomId: string, date: string) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    const to = shifted(d.r.checkIn, d.r.checkOut, addDays(date, -d.grabOffset));
    if (roomId === d.r.roomId && to.checkIn === d.r.checkIn) return;
    setMove({ r: d.r, roomId, ...to });
  };

  const roomName = (id: string) => property?.rooms.find((r) => r.id === id)?.name ?? '';
  const sameType = move ? property?.rooms.find((r) => r.id === move.roomId)?.roomTypeId === move.r.roomTypeId : false;
  const datesMoved = move ? move.checkIn !== move.r.checkIn : false;

  return (
    <div className="max-w-none">
      <div className="flex flex-wrap items-end justify-between gap-6">
        <div>
          <p className="text-xs uppercase tracking-[0.2em] text-muted">Calendar</p>
          <h1 className="mt-3 font-display text-5xl font-light leading-tight">
            {start ? <>{monthLabel(start)}{monthLabel(start) !== monthLabel(addDays(start, nights - 1)) && <> <em>to</em> {monthLabel(addDays(start, nights - 1))}</>}</> : 'Calendar'}
          </h1>
          {property && <p className="mt-2 text-[15px] text-muted">{property.name}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {properties && properties.length > 1 && (
            <select aria-label="Property" className="input w-56" value={propertyId} onChange={(e) => { setPropertyId(e.target.value); setStart(''); }}>
              {properties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          )}
          <Button variant="quiet" aria-label="Earlier" onClick={() => setStart(addDays(start, -7))}>←</Button>
          <Button variant="quiet" onClick={() => setStart(mondayOf(today))}>This week</Button>
          <Button variant="quiet" aria-label="Later" onClick={() => setStart(addDays(start, 7))}>→</Button>
          <select aria-label="Nights shown" className="input w-36" value={nights} onChange={(e) => setNights(Number(e.target.value))}>
            <option value={7}>One week</option>
            <option value={14}>Two weeks</option>
          </select>
        </div>
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-muted">
        {(['confirmed', 'checked_in', 'hold', 'enquiry', 'checked_out'] as const).map((s) => (
          <span key={s} className="flex items-center gap-2"><span className={`inline-block h-3 w-6 ${BAR[s]}`} />{STATUS_LABELS[s]}</span>
        ))}
        <label className="ml-auto flex items-center gap-2">
          <input type="checkbox" checked={showCancelled} onChange={(e) => setShowCancelled(e.target.checked)} /> Show cancelled
        </label>
      </div>

      {err && <div className="mt-6"><Notice>{err}</Notice></div>}
      {properties?.length === 0 && <div className="card mt-8 p-10"><p className="font-display text-3xl font-light">Add a property and its rooms first.</p></div>}
      {property && rooms.length === 0 && <div className="card mt-8 p-10"><p className="font-display text-3xl font-light">This property has no rooms yet.</p></div>}

      {property && rooms.length > 0 && cols.length > 0 && (
        <div className="card mt-6 overflow-x-auto">
          <div style={{ minWidth: LABEL_PX + nights * 72 }}>
            {/* header */}
            <div className="grid border-b border-line" style={{ gridTemplateColumns: `${LABEL_PX}px repeat(${nights}, minmax(0, 1fr))` }}>
              <div className="px-4 py-3 text-[11px] uppercase tracking-[0.16em] text-muted">Room</div>
              {cols.map((d) => {
                const l = dayLabel(d);
                return (
                  <div key={d} className={`border-l border-line px-2 py-2 text-center ${d === today ? 'border-b-2 border-b-brass' : ''} ${weekday(d) >= 5 ? 'bg-bg' : ''}`}>
                    <div className="text-[11px] uppercase tracking-[0.16em] text-muted">{l.weekday}</div>
                    <div className={`font-display text-2xl font-light ${d === today ? 'italic' : ''}`}>{l.day}</div>
                  </div>
                );
              })}
            </div>

            {property.roomTypes.map((type) => {
              const typeRooms = rooms.filter((r) => r.roomTypeId === type.id);
              if (!typeRooms.length) return null;
              return (
                <div key={type.id}>
                  <div className="border-b border-line bg-bg px-4 py-2 text-[11px] uppercase tracking-[0.18em] text-muted">{type.name}</div>
                  {typeRooms.map((room) => {
                    const stays = byRoom.get(room.id) ?? [];
                    const laneOf = lanes(stays.map((s) => ({ ...s, active: ACTIVE_STATUSES.includes(s.status) })));
                    const laneCount = Math.max(1, ...[...laneOf.values()].map((l) => l + 1));
                    return (
                      <div key={room.id} className="grid border-b border-line" style={{ gridTemplateColumns: `${LABEL_PX}px repeat(${nights}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${laneCount}, ${LANE_PX}px)` }}>
                        <div className="flex items-center gap-2 px-4" style={{ gridRow: `1 / span ${laneCount}`, gridColumn: 1 }}>
                          <span className="font-display text-lg font-light">{room.name}</span>
                          {!room.active && <span className="text-[10px] uppercase tracking-[0.16em] text-clay">off sale</span>}
                        </div>
                        {cols.map((d, i) => (
                          <button
                            key={d}
                            type="button"
                            aria-label={`Book ${room.name} from ${longDate(d)}`}
                            className={`border-l border-line transition hover:bg-tint ${weekday(d) >= 5 ? 'bg-bg' : ''} ${d < today ? 'cursor-default' : ''}`}
                            style={{ gridRow: `1 / span ${laneCount}`, gridColumn: i + 2 }}
                            onClick={() => d >= today && setPanel({ kind: 'new', roomId: room.id, checkIn: d })}
                            onDragOver={(e) => { if (drag.current) e.preventDefault(); }}
                            onDrop={(e) => { e.preventDefault(); onDrop(room.id, d); }}
                          />
                        ))}
                        {stays.map((r) => {
                          const s = span(r.checkIn, r.checkOut, start, nights);
                          if (!s) return null;
                          const movable = ['enquiry', 'hold', 'confirmed'].includes(r.status);
                          return (
                            <button
                              key={r.id}
                              type="button"
                              draggable={movable}
                              onDragStart={(e) => {
                                const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
                                const col = Math.min(s.length - 1, Math.floor(((e.clientX - box.left) / box.width) * s.length));
                                // Which night of the stay was grabbed, so it lands under the pointer.
                                drag.current = { r, grabOffset: daysBetween(r.checkIn, addDays(start, s.start + col)) };
                                e.dataTransfer.effectAllowed = 'move';
                                e.dataTransfer.setData('text/plain', r.reference);
                              }}
                              onClick={() => setPanel({ kind: 'view', id: r.id })}
                              aria-label={`${r.guestName}, ${STATUS_LABELS[r.status]}, ${longDate(r.checkIn)} to ${longDate(r.checkOut)}`}
                              className={`relative z-10 m-1 flex items-center overflow-hidden whitespace-nowrap px-3 text-left text-[13px] ${BAR[r.status]} ${movable ? 'cursor-grab active:cursor-grabbing' : ''} ${s.clippedStart ? 'ml-0' : ''} ${s.clippedEnd ? 'mr-0' : ''}`}
                              style={{ gridRow: (laneOf.get(r.id) ?? 0) + 1, gridColumn: `${s.start + 2} / span ${s.length}` }}
                            >
                              {s.clippedStart && <span aria-hidden className="mr-1">‹</span>}
                              <span className="truncate">{r.guestName}</span>
                              {r.adults + r.children > 1 && <span className="ml-2 opacity-70">{r.adults + r.children}</span>}
                              {s.clippedEnd && <span aria-hidden className="ml-auto pl-1">›</span>}
                            </button>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      )}
      <p className="mt-3 text-xs text-muted">Click a free night to book it. Drag a booking to move it to another room or other nights.</p>

      {move && (
        <div role="dialog" aria-modal="true" aria-labelledby="move-h" className="fixed inset-0 z-40 flex items-center justify-center bg-cypress/40 p-4">
          <div className="card w-full max-w-md bg-card p-8">
            <h2 id="move-h" className="font-display text-3xl font-light">Move <em>{move.r.guestName}</em>?</h2>
            <p className="mt-4 text-[15px] leading-relaxed text-muted">
              {move.r.reference}: {roomName(move.r.roomId)}, {longDate(move.r.checkIn)} – {longDate(move.r.checkOut)}
              <br />to <span className="text-ink">{roomName(move.roomId)}, {longDate(move.checkIn)} – {longDate(move.checkOut)}</span>
            </p>
            <p className="mt-4 text-sm text-muted">
              {sameType && !datesMoved ? 'Same room type and nights: the price stays as sold.' : 'The stay will be priced again on its rate plan.'}
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              <Button onClick={() => confirmMove(false)} loading={busy}>Move</Button>
              {canSetPrice && !(sameType && !datesMoved) && <Button variant="quiet" onClick={() => confirmMove(true)} disabled={busy}>Move, keep price</Button>}
              <Button variant="quiet" onClick={() => setMove(null)} disabled={busy}>Cancel</Button>
            </div>
          </div>
        </div>
      )}

      {panel?.kind === 'new' && property && (
        <NewBookingPanel
          property={property}
          plans={plans}
          roomId={panel.roomId}
          checkIn={panel.checkIn}
          today={today}
          canOverride={canSetPrice}
          onClose={() => setPanel(null)}
          onCreated={async (r) => { await load(); setPanel({ kind: 'view', id: r.id }); }}
        />
      )}
      {panel?.kind === 'view' && property && (
        <BookingPanel
          id={panel.id}
          property={property}
          today={today}
          canOverride={canSetPrice}
          onClose={() => setPanel(null)}
          onChanged={load}
        />
      )}
    </div>
  );
}
