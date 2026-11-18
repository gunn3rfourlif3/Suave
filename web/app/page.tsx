'use client';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { api, Me } from '@/lib/api';
import { Notice } from '@/components/ui';
import { TodayData, today as fetchToday } from '@/lib/guests';
import { inventory, PropertyDetail, PropertySummary } from '@/lib/inventory';
import { Reservation, reservations } from '@/lib/reservations';
import { ACTIVE_STATUSES, STATUS_BAR, STATUS_LABELS } from '@/lib/reservation-status';
import { addDays, dayLabel, days, lanes, longDate, span, weekday } from '@/lib/grid';

const NIGHTS = 7;
const LANE_PX = 30;
const LABEL_PX = 132;

/** The property's own clock decides the greeting, not the browser's. */
function greeting(timezone: string, now = new Date()): string {
  let hour = 9;
  try {
    hour = Number(new Intl.DateTimeFormat('en-ZA', { hour: 'numeric', hourCycle: 'h23', timeZone: timezone }).format(now));
  } catch { /* unknown zone: morning is a safe guess */ }
  return hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
}

const firstName = (me: Me | null) => (me?.name ?? '').trim().split(/\s+/)[0] || '';
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function Tile({ label, value, sub, highlight, children }: { label: string; value: string; sub?: string; highlight?: boolean; children?: React.ReactNode }) {
  // The one Brass tile carries Cypress text: Brass is never text on Bone, and Bone on Brass is too faint.
  const look = highlight ? 'bg-brass text-cypress border border-brass' : 'card';
  return (
    <div className={`${look} flex min-h-[176px] flex-col p-6`}>
      <p className={`text-[11px] uppercase tracking-[0.18em] ${highlight ? 'text-cypress' : 'text-muted'}`}>{label}</p>
      <p className="mt-3 font-display text-6xl font-light leading-none">{value}</p>
      {sub && <p className={`mt-3 text-sm ${highlight ? 'text-cypress' : 'text-muted'}`}>{sub}</p>}
      {children}
    </div>
  );
}

/**
 * Today: a greeting, the day in four tiles (one Brass "Needs you"), the week
 * of rooms ahead, and the two guests worth a personal touch. Everything comes
 * from the API's /today read and the reservation list; nothing is estimated.
 */
export default function TodayPage() {
  const [me, setMe] = useState<Me | null>(null);
  const [properties, setProperties] = useState<PropertySummary[] | null>(null);
  const [propertyId, setPropertyId] = useState('');
  const [property, setProperty] = useState<PropertyDetail | null>(null);
  const [data, setData] = useState<TodayData | null>(null);
  const [week, setWeek] = useState<Reservation[]>([]);
  const [err, setErr] = useState('');

  useEffect(() => {
    api.me().then(setMe).catch(() => {});
    inventory.properties().then((ps) => {
      setProperties(ps);
      const first = ps.find((p) => p.status === 'active') ?? ps[0];
      if (first) setPropertyId(first.id);
    }).catch((e) => setErr(e.message));
  }, []);

  useEffect(() => {
    if (!propertyId) return;
    let live = true;
    (async () => {
      try {
        // One after another: the page is small and the API is one connection per request anyway.
        const t = await fetchToday(propertyId);
        const p = await inventory.property(propertyId);
        const w = await reservations.list(propertyId, t.today, addDays(t.today, NIGHTS));
        if (!live) return;
        setData(t); setProperty(p); setWeek(w); setErr('');
      } catch (e: any) { if (live) setErr(e.message); }
    })();
    return () => { live = false; };
  }, [propertyId]);

  const tz = data?.property.timezone ?? 'Africa/Johannesburg';
  const name = firstName(me);
  const dateLine = data ? `${['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'][weekday(data.today)]}, ${longDate(data.today)}` : '';

  const cols = useMemo(() => (data ? days(data.today, NIGHTS) : []), [data]);
  const rooms = useMemo(() => {
    if (!property) return [];
    const order = new Map(property.roomTypes.map((t, i) => [t.id, i]));
    return [...property.rooms].filter((r) => r.active || week.some((s) => s.roomId === r.id))
      .sort((a, b) => (order.get(a.roomTypeId) ?? 0) - (order.get(b.roomTypeId) ?? 0) || a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  }, [property, week]);
  const byRoom = useMemo(() => {
    const m = new Map<string, Reservation[]>();
    for (const r of week) m.set(r.roomId, [...(m.get(r.roomId) ?? []), r]);
    return m;
  }, [week]);

  const t = data?.tiles;
  const moments = data?.moments.slice(0, 2) ?? [];

  return (
    <div className="max-w-6xl">
      <div className="flex flex-wrap items-end justify-between gap-6">
        <div>
          <p className="text-xs uppercase tracking-[0.2em] text-muted">{dateLine || ' '}</p>
          <h1 className="mt-3 font-display text-5xl font-light leading-tight text-ink">
            {greeting(tz)}{name ? <>, <em>{name}</em></> : null}.
          </h1>
          {t && (
            <p className="mt-3 max-w-2xl text-[15px] leading-relaxed text-muted">
              {data!.property.name}: {t.arrivals.total ? plural(t.arrivals.total, 'arrival') : 'no arrivals'}, {t.departures.total ? plural(t.departures.total, 'departure') : 'no departures'}
              {' '}and {plural(t.inHouse.rooms, 'room')} taken tonight.
            </p>
          )}
        </div>
        {properties && properties.length > 1 && (
          <select aria-label="Property" className="input w-56" value={propertyId} onChange={(e) => setPropertyId(e.target.value)}>
            {properties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        )}
      </div>

      {err && <div className="mt-6"><Notice>{err}</Notice></div>}
      {properties?.length === 0 && (
        <div className="card mt-8 p-10">
          <p className="font-display text-3xl font-light">Add a property and its rooms, and Today fills with its day.</p>
          <Link href="/properties" className="mt-4 inline-block text-[13px] uppercase tracking-[0.16em] text-muted underline-offset-4 hover:underline">Properties</Link>
        </div>
      )}

      {t && (
        <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Tile label="Arrivals" value={String(t.arrivals.total)} sub={t.arrivals.total ? `${t.arrivals.checkedIn} checked in` : 'None today'}>
            <NameList items={data!.arrivals.filter((a) => a.status !== 'checked_in' && a.status !== 'checked_out')} />
          </Tile>
          <Tile label="Departures" value={String(t.departures.total)} sub={t.departures.total ? `${t.departures.checkedOut} checked out` : 'None today'}>
            <NameList items={data!.departures.filter((d) => d.status === 'checked_in')} />
          </Tile>
          <Tile label="Tonight" value={`${t.inHouse.occupancyPct}%`} sub={`${t.inHouse.rooms} of ${plural(t.inHouse.sellable, 'room')} · ${plural(t.inHouse.guests, 'guest')} in house`} />
          <Tile label="Needs you" value={String(t.needsYou)} sub={t.needsYou ? undefined : 'Nothing waiting.'} highlight>
            {data!.needsYou.length > 0 && (
              <ul className="mt-3 space-y-2 text-sm">
                {data!.needsYou.slice(0, 3).map((n) => (
                  <li key={n.reservationId}><span className="font-medium">{n.guestName}</span> · {n.text}</li>
                ))}
                {data!.needsYou.length > 3 && <li><Link href="/calendar" className="underline underline-offset-4">and {data!.needsYou.length - 3} more</Link></li>}
              </ul>
            )}
          </Tile>
        </div>
      )}

      {data && property && rooms.length > 0 && (
        <section className="mt-10">
          <div className="flex items-baseline justify-between">
            <h2 className="font-display text-3xl font-light">The week <em>ahead</em></h2>
            <Link href="/calendar" className="text-[13px] uppercase tracking-[0.16em] text-muted hover:text-ink">Calendar</Link>
          </div>
          <div className="card mt-4 overflow-x-auto">
            <div style={{ minWidth: LABEL_PX + NIGHTS * 64 }}>
              <div className="grid border-b border-line" style={{ gridTemplateColumns: `${LABEL_PX}px repeat(${NIGHTS}, minmax(0, 1fr))` }}>
                <div />
                {cols.map((d) => {
                  const l = dayLabel(d);
                  return (
                    <div key={d} className={`border-l border-line px-2 py-2 text-center ${d === data.today ? 'border-b-2 border-b-brass' : ''}`}>
                      <div className="text-[10px] uppercase tracking-[0.16em] text-muted">{l.weekday}</div>
                      <div className={`font-display text-xl font-light ${d === data.today ? 'italic' : ''}`}>{l.day}</div>
                    </div>
                  );
                })}
              </div>
              {rooms.map((room) => {
                const stays = byRoom.get(room.id) ?? [];
                const laneOf = lanes(stays.map((s) => ({ ...s, active: ACTIVE_STATUSES.includes(s.status) })));
                const laneCount = Math.max(1, ...[...laneOf.values()].map((l) => l + 1));
                return (
                  <div key={room.id} className="grid border-b border-line last:border-b-0"
                    style={{ gridTemplateColumns: `${LABEL_PX}px repeat(${NIGHTS}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${laneCount}, ${LANE_PX}px)` }}>
                    <div className="flex items-center px-4 font-display text-base font-light" style={{ gridRow: `1 / span ${laneCount}`, gridColumn: 1 }}>{room.name}</div>
                    {cols.map((d, i) => (
                      <div key={d} className={`border-l border-line ${weekday(d) >= 5 ? 'bg-bg' : ''}`} style={{ gridRow: `1 / span ${laneCount}`, gridColumn: i + 2 }} />
                    ))}
                    {stays.map((r) => {
                      const s = span(r.checkIn, r.checkOut, data.today, NIGHTS);
                      if (!s) return null;
                      return (
                        <Link key={r.id} href="/calendar" title={`${r.guestName} · ${STATUS_LABELS[r.status]} · ${longDate(r.checkIn)} – ${longDate(r.checkOut)}`}
                          className={`relative z-10 m-[3px] flex items-center overflow-hidden whitespace-nowrap px-2 text-[12px] ${STATUS_BAR[r.status]}`}
                          style={{ gridRow: (laneOf.get(r.id) ?? 0) + 1, gridColumn: `${s.start + 2} / span ${s.length}` }}>
                          {s.clippedStart && <span aria-hidden className="mr-1">‹</span>}
                          <span className="truncate">{r.guestName}</span>
                          {r.guestVip && <span aria-label="VIP" className="ml-1 inline-block h-[6px] w-[6px] shrink-0 rounded-full bg-brass" />}
                        </Link>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      )}

      {data && (
        <section className="mt-10">
          <h2 className="font-display text-3xl font-light">Guest <em>moments</em></h2>
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            {moments.map((m) => (
              <Link key={m.guestId} href={`/guests/${m.guestId}`} className="card block p-8 transition hover:border-ink">
                <p className="text-[11px] uppercase tracking-[0.18em] text-muted">{m.title}</p>
                <p className="mt-3 font-display text-4xl font-light leading-tight">{m.guestName}</p>
                <p className="mt-3 text-[15px] text-muted">{m.detail}</p>
              </Link>
            ))}
            {moments.length < 2 && (
              <div className="card p-8">
                <p className="text-[11px] uppercase tracking-[0.18em] text-muted">{moments.length ? 'And otherwise' : 'This week'}</p>
                <p className="mt-3 font-display text-3xl font-light italic leading-tight">No other birthdays, anniversaries or VIPs in the next seven days.</p>
                <p className="mt-3 text-[15px] text-muted">Add occasions to a guest&rsquo;s profile and they appear here when they fall during a stay.</p>
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}

function NameList({ items }: { items: TodayData['arrivals'] }) {
  if (!items.length) return null;
  return (
    <ul className="mt-3 space-y-1 text-sm">
      {items.slice(0, 3).map((a) => (
        <li key={a.id} className="truncate">
          {a.guestId ? <Link href={`/guests/${a.guestId}`} className="hover:underline">{a.guestName}</Link> : a.guestName}
          <span className="text-muted"> · {a.roomName}</span>
          {a.vip && <span className="ml-2 text-[10px] uppercase tracking-[0.16em]">VIP</span>}
        </li>
      ))}
      {items.length > 3 && <li className="text-muted">and {items.length - 3} more</li>}
    </ul>
  );
}
