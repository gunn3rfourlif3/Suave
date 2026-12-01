'use client';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { Notice } from '@/components/ui';
import { TodayData, today as fetchToday } from '@/lib/guests';
import { housekeeping } from '@/lib/housekeeping';
import { inventory, PropertyDetail, PropertySummary } from '@/lib/inventory';
import { Reservation, reservations } from '@/lib/reservations';
import { ACTIVE_STATUSES } from '@/lib/reservation-status';
import { addDays, dayLabel, days, lanes, longDate, span, weekday } from '@/lib/grid';

const NIGHTS = 7;
const LABEL_PX = 160;
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];

const say = (n: number) => WORDS[n] ?? String(n);
const many = (n: number, one: string, more = /[^aeiou]y$/.test(one) ? `${one.slice(0, -1)}ies` : `${one}s`) => `${say(n)} ${n === 1 ? one : more}`;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * The headline is the day in one line, as the brand book's "Three arrivals,
 * one anniversary." The italic half is the most personal thing true today:
 * an occasion, then departures, then who is in the house.
 */
function headline(d: TodayData): [string, string] {
  const first = cap(many(d.tiles.arrivals.total, 'arrival'));
  const todays = d.moments.filter((m) => m.date === d.today);
  if (todays.length) {
    const counts = new Map<string, number>();
    for (const m of todays) {
      const label = m.kind === 'vip' ? 'VIP' : m.kind;
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    const [label, n] = [...counts.entries()][0];
    return [first, label === 'VIP' ? `${say(n)} ${n === 1 ? 'VIP' : 'VIPs'}` : many(n, label)];
  }
  if (d.tiles.departures.total) return [first, many(d.tiles.departures.total, 'departure')];
  if (d.tiles.inHouse.rooms) return [first, `${many(d.tiles.inHouse.rooms, 'room')} in house`];
  return [first, 'a quiet house'];
}

function Tile({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  // The one Brass tile carries Cypress text: Brass is never text on Bone.
  return (
    <div className={`flex flex-col gap-[6px] px-[22px] py-5 ${highlight ? 'bg-brass text-cypress' : 'card'}`}>
      <span className={`text-[13px] ${highlight ? 'font-medium' : 'text-muted'}`}>{label}</span>
      <span className="font-display text-[40px] leading-[1.15]">{value}</span>
    </div>
  );
}

/** Bars on the week: tonight's stays in the brand colour, later ones in Linen, holds in Hold. */
function barLook(r: Reservation, today: string) {
  if (r.status === 'hold') return 'bg-hold text-ink';
  if (r.status === 'enquiry') return 'border border-dashed border-[#B5AA97] text-muted';
  return r.checkIn <= today ? 'bg-brand text-onbrand' : 'bg-linen text-ink';
}

function barText(r: Reservation) {
  if (r.status === 'hold') {
    const until = r.holdExpiresAt
      ? new Intl.DateTimeFormat('en-ZA', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(r.holdExpiresAt))
      : null;
    return ['Hold', r.guestName, until && `expires ${until}`].filter(Boolean).join(' · ');
  }
  if (r.status === 'enquiry') return `Enquiry · ${r.guestName}`;
  return r.guestVip ? `${r.guestName} · VIP` : r.guestName;
}

/**
 * Today, laid out exactly as the chosen "Seal in Cypress" daily brief: the
 * day in a headline, four tiles (one Brass "Needs you"), this week's rooms,
 * and two cards: the guest moment on Cypress, the first thing that needs a
 * person on Paper. Everything comes from the API; nothing is estimated.
 */
export default function TodayPage() {
  const [properties, setProperties] = useState<PropertySummary[] | null>(null);
  const [propertyId, setPropertyId] = useState('');
  const [property, setProperty] = useState<PropertyDetail | null>(null);
  const [data, setData] = useState<TodayData | null>(null);
  const [toTurn, setToTurn] = useState<number | null>(null);
  const [week, setWeek] = useState<Reservation[]>([]);
  const [err, setErr] = useState('');

  useEffect(() => {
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
        const t = await fetchToday(propertyId);
        const p = await inventory.property(propertyId);
        const w = await reservations.list(propertyId, t.today, addDays(t.today, NIGHTS));
        // The housekeeping board owns "rooms to clean"; a role that cannot read it just sees a dash.
        const b = await housekeeping.board(propertyId).catch(() => null);
        if (!live) return;
        setData(t); setProperty(p); setWeek(w); setToTurn(b ? b.summary.toClean : null); setErr('');
      } catch (e: any) { if (live) setErr(e.message); }
    })();
    return () => { live = false; };
  }, [propertyId]);

  const cols = useMemo(() => (data ? days(data.today, NIGHTS) : []), [data]);
  const rooms = useMemo(() => {
    if (!property) return [];
    const order = new Map(property.roomTypes.map((t, i) => [t.id, i]));
    return [...property.rooms].filter((r) => r.active || week.some((s) => s.roomId === r.id))
      .sort((a, b) => (order.get(a.roomTypeId) ?? 0) - (order.get(b.roomTypeId) ?? 0) || a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  }, [property, week]);
  const byRoom = useMemo(() => {
    const m = new Map<string, Reservation[]>();
    for (const r of week) if (r.status !== 'cancelled' && r.status !== 'no_show') m.set(r.roomId, [...(m.get(r.roomId) ?? []), r]);
    return m;
  }, [week]);

  const t = data?.tiles;
  const dateLine = data ? `${WEEKDAYS[weekday(data.today)]} ${Number(data.today.slice(8, 10))} ${MONTHS[Number(data.today.slice(5, 7)) - 1]}` : '';
  const [lead, italic] = data ? headline(data) : ['', ''];
  const moment = data?.moments[0];
  const need = data?.needsYou[0];
  const moreNeeds = (data?.needsYou.length ?? 0) - 1;
  const cols7 = `${LABEL_PX}px repeat(${NIGHTS}, minmax(0, 1fr))`;

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-end justify-between gap-6">
        <div className="flex flex-col gap-[6px]">
          <p className="text-[11px] uppercase tracking-[0.3em] text-muted">{dateLine || ' '}</p>
          <h1 className="font-display text-[52px] font-light leading-[1.2]">
            {data ? <>{lead}, <em>{italic}</em>.</> : ' '}
          </h1>
        </div>
        <div className="flex items-center gap-4">
          {properties && properties.length > 1 && (
            <select aria-label="Property" className="input w-56" value={propertyId} onChange={(e) => setPropertyId(e.target.value)}>
              {properties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          )}
          <Link href="/calendar?new=1" className="inline-flex min-h-[44px] items-center bg-brand px-[22px] py-[14px] text-sm text-onbrand hover:opacity-90">
            New reservation
          </Link>
        </div>
      </div>

      {err && <Notice>{err}</Notice>}
      {properties?.length === 0 && (
        <div className="card px-7 py-[26px]">
          <p className="font-display text-[22px] italic">Add a property and its rooms, and Today fills with its day.</p>
          <Link href="/properties" className="mt-2 inline-block text-sm text-muted underline underline-offset-4">Properties</Link>
        </div>
      )}

      {t && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Tile label="Occupancy tonight" value={`${t.inHouse.occupancyPct}%`} />
          <Tile label="Arrivals · Departures" value={`${t.arrivals.total} · ${t.departures.total}`} />
          <Tile label="Rooms to turn" value={toTurn === null ? '–' : String(toTurn)} />
          <Tile label="Needs you" value={String(t.needsYou)} highlight />
        </div>
      )}

      {data && property && rooms.length > 0 && (
        <section className="card flex flex-col gap-[14px] px-7 py-[26px]">
          <h2 className="text-[11px] font-medium uppercase tracking-[0.3em] text-muted">This week</h2>
          <div className="overflow-x-auto">
            <div className="flex min-w-[720px] flex-col gap-[14px]">
              <div className="grid border-b border-line pb-2 text-xs text-muted" style={{ gridTemplateColumns: cols7 }}>
                <span />
                {cols.map((d) => { const l = dayLabel(d); return <span key={d}>{l.weekday} {l.day}</span>; })}
              </div>
              <div className="flex flex-col gap-3 text-[13px]">
                {rooms.map((room) => {
                  const stays = (byRoom.get(room.id) ?? []).sort((a, b) => a.checkIn.localeCompare(b.checkIn));
                  const laneOf = lanes(stays.map((s) => ({ ...s, active: ACTIVE_STATUSES.includes(s.status) })));
                  const laneCount = Math.max(1, ...[...laneOf.values()].map((l) => l + 1));
                  return (
                    <div key={room.id} className="grid items-center gap-y-1" style={{ gridTemplateColumns: cols7 }}>
                      <span style={{ gridRow: `1 / span ${laneCount}`, gridColumn: 1 }}>{room.name}</span>
                      {stays.length === 0 && (
                        <Link href="/calendar" className="border border-dashed border-[#B5AA97] px-3 py-2 text-xs text-muted hover:border-ink"
                          style={{ gridRow: 1, gridColumn: `2 / span ${NIGHTS}` }}>
                          Open: {NIGHTS} nights available
                        </Link>
                      )}
                      {stays.map((r) => {
                        const s = span(r.checkIn, r.checkOut, data.today, NIGHTS);
                        if (!s) return null;
                        return (
                          <Link key={r.id} href="/calendar" title={`${r.guestName} · ${longDate(r.checkIn)} – ${longDate(r.checkOut)}`}
                            className={`truncate whitespace-nowrap px-3 py-[9px] text-xs ${barLook(r, data.today)}`}
                            style={{ gridRow: (laneOf.get(r.id) ?? 0) + 1, gridColumn: `${s.start + 2} / span ${s.length}` }}>
                            {barText(r)}
                          </Link>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </section>
      )}

      {data && (
        <section className="grid gap-4 md:grid-cols-2">
          {moment ? (
            <Link href={`/guests/${moment.guestId}`} className="flex flex-col gap-[6px] bg-cypress px-[26px] py-[22px] text-bone hover:opacity-95">
              <span className="font-display text-[22px] italic">{moment.guestName} · {moment.title.toLowerCase()}</span>
              <span className="text-sm font-light text-sand">{moment.detail}</span>
            </Link>
          ) : (
            <div className="flex flex-col gap-[6px] bg-cypress px-[26px] py-[22px] text-bone">
              <span className="font-display text-[22px] italic">No birthdays, anniversaries or VIPs this week</span>
              <span className="text-sm font-light text-sand">Add occasions to a guest&rsquo;s profile and they appear here when they fall during a stay.</span>
            </div>
          )}
          {need ? (
            <Link href="/calendar" className="card flex flex-col gap-[6px] px-[26px] py-[22px] hover:border-ink">
              <span className="font-display text-[22px] italic">{need.guestName}</span>
              <span className="text-sm font-light text-muted">
                {need.text}{moreNeeds > 0 && <> · <span className="underline underline-offset-4">{moreNeeds} more need you</span></>}
              </span>
            </Link>
          ) : (
            <div className="card flex flex-col gap-[6px] px-[26px] py-[22px]">
              <span className="font-display text-[22px] italic">Nothing needs you</span>
              <span className="text-sm font-light text-muted">Late arrivals, lapsing holds and waiting enquiries appear here.</span>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
