'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Field, Notice } from '@/components/ui';
import { inventory, PropertySummary } from '@/lib/inventory';
import { rand, shortDate } from '@/lib/rates';
import { NightRow, Pace, PacePoint, pct, Performance, presets, reports, sourceName } from '@/lib/reports';

const label = 'text-[11px] font-medium uppercase tracking-[0.18em] text-muted';
// The browser's own day (en-CA writes YYYY-MM-DD), not UTC's, which is yesterday until 02:00 in SA.
const today = () => new Date().toLocaleDateString('en-CA');
const nightsLabel = (n: number) => `${n.toLocaleString('en-ZA')} night${n === 1 ? '' : 's'}`;

/**
 * How the house is doing: occupancy, ADR and RevPAR for a window, by night,
 * room type and channel, and the booking pace against the same window last
 * year. Every figure is room revenue without VAT and levy, as sold.
 */
export default function ReportsPage() {
  const [properties, setProperties] = useState<PropertySummary[] | null>(null);
  const [propertyId, setPropertyId] = useState('');
  const windows = useMemo(() => presets(today()), []);
  const [range, setRange] = useState({ key: 'this-month', from: windows[0].from, to: windows[0].to });
  const [perf, setPerf] = useState<Performance | null>(null);
  const [pace, setPace] = useState<Pace | null>(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    inventory.properties().then((list) => {
      setProperties(list);
      const first = list.find((p) => p.status === 'active') ?? list[0];
      if (first) setPropertyId(first.id);
    }).catch((e) => setErr(e.message));
  }, []);

  const load = useCallback(async () => {
    if (!propertyId || !range.from || !range.to || range.to <= range.from) return;
    setErr('');
    try {
      const p = await reports.performance(propertyId, range.from, range.to);
      setPerf(p);
      setPace(await reports.pace(propertyId, range.from, range.to));
    } catch (e: any) { setErr(e.message); }
  }, [propertyId, range.from, range.to]);
  useEffect(() => { load(); }, [load]);

  const t = perf?.totals;
  return (
    <div className="max-w-6xl">
      <div className="flex flex-wrap items-end justify-between gap-6">
        <div>
          <p className="text-xs uppercase tracking-[0.2em] text-muted">Reports</p>
          <h1 className="mt-3 font-display text-5xl font-light leading-tight">{perf ? perf.property.name : 'Reports'}</h1>
          <p className="mt-2 text-[15px] text-muted">{shortDate(range.from)} to {shortDate(range.to)} (departure). Room revenue excludes VAT and tourism levy.</p>
        </div>
        {properties && properties.length > 1 && (
          <Field label="Property" htmlFor="rp-prop">
            <select id="rp-prop" className="input w-64" value={propertyId} onChange={(e) => setPropertyId(e.target.value)}>
              {properties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
        )}
      </div>

      <div className="mt-8 flex flex-wrap items-end gap-x-6 gap-y-4">
        <div className="flex flex-wrap gap-x-5 gap-y-2" role="group" aria-label="Report window">
          {windows.map((w) => (
            <button
              key={w.key}
              onClick={() => setRange({ key: w.key, from: w.from, to: w.to })}
              className={`border-b-2 pb-1 text-xs uppercase tracking-[0.16em] ${range.key === w.key ? 'border-brass text-ink' : 'border-transparent text-muted hover:text-ink'}`}
            >{w.label}</button>
          ))}
        </div>
        <div className="flex gap-3">
          <Field label="From" htmlFor="rp-from">
            <input id="rp-from" type="date" className="input" value={range.from} onChange={(e) => setRange({ key: 'custom', from: e.target.value, to: range.to })} />
          </Field>
          <Field label="To (departure)" htmlFor="rp-to">
            <input id="rp-to" type="date" className="input" value={range.to} onChange={(e) => setRange({ key: 'custom', from: range.from, to: e.target.value })} />
          </Field>
        </div>
      </div>

      {err && <div className="mt-8"><Notice>{err}</Notice></div>}
      {!perf && !err && properties?.length !== 0 && <p className="mt-10 text-sm text-muted">Loading figures…</p>}

      {perf && t && (
        <>
          <div className="mt-10 grid grid-cols-2 gap-px border border-line bg-line lg:grid-cols-4">
            <Tile title="Occupancy" value={pct(t.occupancyBps)} detail={`${nightsLabel(t.soldNights)} of ${t.availableNights.toLocaleString('en-ZA')}`} />
            <Tile title="ADR" value={rand(t.adrCents)} detail="Average rate per night sold" />
            <Tile title="RevPAR" value={rand(t.revparCents)} detail="Revenue per available night" />
            <Tile title="Room revenue" value={rand(t.revenueCents)} detail={t.unpricedNights ? `${nightsLabel(t.unpricedNights)} from channel calendars carry no price` : 'As sold, before VAT'} />
          </div>

          <section className="mt-14">
            <h2 className="font-display text-3xl font-light">Occupancy by night</h2>
            <NightsChart nights={perf.nights} />
            <details className="mt-4">
              <summary className={`${label} cursor-pointer`}>Show as a table</summary>
              <table className="mt-4 w-full text-sm">
                <thead><tr className={label}><th className="py-2 text-left">Night</th><th className="text-right">Sold</th><th className="text-right">Available</th><th className="text-right">Occupancy</th><th className="text-right">Revenue</th></tr></thead>
                <tbody>
                  {perf.nights.map((n) => (
                    <tr key={n.date} className="border-t border-line">
                      <td className="py-2">{shortDate(n.date)}</td><td className="text-right">{n.sold}</td><td className="text-right">{n.available}</td>
                      <td className="text-right">{n.available ? pct(Math.round((n.sold * 10_000) / n.available)) : '–'}</td><td className="text-right">{rand(n.revenueCents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          </section>

          <div className="mt-14 grid gap-10 lg:grid-cols-2">
            <section>
              <h2 className="font-display text-3xl font-light">By room type</h2>
              <table className="mt-6 w-full text-sm">
                <thead><tr className={label}><th className="py-2 text-left">Type</th><th className="text-right">Occupancy</th><th className="text-right">ADR</th><th className="text-right">RevPAR</th></tr></thead>
                <tbody>
                  {perf.byRoomType.map((r) => (
                    <tr key={r.roomTypeId} className="border-t border-line">
                      <td className="py-3">{r.name}</td><td className="text-right">{pct(r.occupancyBps)}</td><td className="text-right">{rand(r.adrCents)}</td><td className="text-right">{rand(r.revparCents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
            <section>
              <h2 className="font-display text-3xl font-light">Where bookings came from</h2>
              <table className="mt-6 w-full text-sm">
                <thead><tr className={label}><th className="py-2 text-left">Channel</th><th className="text-right">Stays</th><th className="text-right">Nights</th><th className="text-right">Revenue</th></tr></thead>
                <tbody>
                  {perf.bySource.map((s) => (
                    <tr key={s.source} className="border-t border-line">
                      <td className="py-3">{sourceName(s.source)}</td><td className="text-right">{s.stays}</td><td className="text-right">{s.nights}</td>
                      <td className="text-right">{s.revenueCents ? rand(s.revenueCents) : <span className="text-muted">No price</span>}</td>
                    </tr>
                  ))}
                  {!perf.bySource.length && <tr className="border-t border-line"><td colSpan={4} className="py-3 text-muted">Nothing sold in this window yet.</td></tr>}
                </tbody>
              </table>
            </section>
          </div>

          {pace && <PaceSection pace={pace} />}
        </>
      )}
    </div>
  );
}

function Tile({ title, value, detail }: { title: string; value: string; detail: string }) {
  return (
    <div className="bg-card p-6">
      <p className={label}>{title}</p>
      <p className="mt-3 font-display text-4xl font-light">{value}</p>
      <p className="mt-2 text-xs leading-relaxed text-muted">{detail}</p>
    </div>
  );
}

/** One series, so no legend: the heading names it. Bars grow from the baseline; hover names the night. */
function NightsChart({ nights }: { nights: NightRow[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 960, H = 220, top = 12, bottom = 28, left = 36;
  const plotW = W - left, plotH = H - top - bottom;
  const step = plotW / Math.max(1, nights.length);
  const barW = Math.max(2, step - 2);
  const y = (f: number) => top + plotH * (1 - f);
  const labelEvery = Math.ceil(nights.length / 12);
  const h = hover !== null ? nights[hover] : null;
  return (
    <div className="relative mt-6">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Occupancy for each night of the window">
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line x1={left} x2={W} y1={y(f)} y2={y(f)} stroke="var(--line)" strokeWidth={1} />
            <text x={left - 6} y={y(f) + 4} textAnchor="end" fontSize={11} fill="var(--muted)">{f * 100}%</text>
          </g>
        ))}
        {nights.map((n, i) => {
          const f = n.available ? Math.min(1, n.sold / n.available) : 0;
          const x = left + i * step + 1;
          return (
            <g key={n.date} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect x={left + i * step} y={top} width={step} height={plotH} fill="transparent" />
              {f > 0 && <rect x={x} y={y(f)} width={barW} height={plotH * f} fill={hover === i ? 'var(--accent)' : 'var(--brand)'} />}
              {i % labelEvery === 0 && (
                <text x={x + barW / 2} y={H - 8} textAnchor="middle" fontSize={11} fill="var(--muted)">{shortDate(n.date).replace(/ \d{4}$/, '')}</text>
              )}
            </g>
          );
        })}
      </svg>
      {h && (
        <div className="pointer-events-none absolute right-0 top-0 border border-line bg-card px-4 py-3 text-sm">
          <p className="font-medium">{shortDate(h.date)}</p>
          <p className="text-muted">{h.sold} of {h.available} rooms · {h.available ? pct(Math.round((h.sold * 10_000) / h.available)) : '–'}</p>
          <p className="text-muted">{rand(h.revenueCents)}</p>
        </div>
      )}
    </div>
  );
}

function PaceSection({ pace }: { pace: Pace }) {
  const ob = pace.onBooks;
  const diff = ob ? ob.roomNights - ob.lastYearRoomNights : 0;
  return (
    <section className="mt-14">
      <h2 className="font-display text-3xl font-light">Booking pace</h2>
      <p className="mt-2 text-sm text-muted">
        Room nights in this window on the books at each day before it opens, against the same window last year
        ({shortDate(pace.lastYear.from)} to {shortDate(pace.lastYear.to)}).
      </p>
      {ob && (
        <div className="mt-6 grid grid-cols-2 gap-px border border-line bg-line lg:grid-cols-3">
          <Tile title="On the books" value={nightsLabel(ob.roomNights)} detail={rand(ob.revenueCents)} />
          <Tile
            title="Against last year"
            value={`${diff > 0 ? '+' : diff < 0 ? '−' : ''}${nightsLabel(Math.abs(diff))}`}
            detail={`Last year at this point: ${nightsLabel(ob.lastYearRoomNights)}, ${rand(ob.lastYearRevenueCents)}`}
          />
          <Tile title="Picked up in 7 days" value={pace.pickup7 === null ? '–' : nightsLabel(pace.pickup7)} detail="Room nights added this week, less cancellations" />
        </div>
      )}
      {pace.points.length > 1 ? <PaceChart points={pace.points} /> : (
        <p className="mt-6 text-sm text-muted">The window has opened or is too close to draw a curve; the figures above are as of today.</p>
      )}
    </section>
  );
}

/** Two series: a legend plus direct labels at the line ends; last year dashed so colour is not the only cue. */
function PaceChart({ points }: { points: PacePoint[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 960, H = 260, top = 16, bottom = 28, left = 40, right = 110;
  const plotW = W - left - right, plotH = H - top - bottom;
  const max = Math.max(1, ...points.map((p) => Math.max(p.roomNights, p.lastYearRoomNights)));
  const first = points[0].daysBefore, last = points[points.length - 1].daysBefore;
  const x = (d: number) => left + (first === last ? 0 : ((first - d) / (first - last)) * plotW);
  const y = (v: number) => top + plotH * (1 - v / max);
  const path = (k: 'roomNights' | 'lastYearRoomNights') => points.map((p, i) => `${i ? 'L' : 'M'}${x(p.daysBefore).toFixed(1)},${y(p[k]).toFixed(1)}`).join(' ');
  const end = points[points.length - 1];
  const h = hover !== null ? points[hover] : null;
  const ticks = [0, Math.round(max / 2), max];
  return (
    <div className="relative mt-6">
      <div className="mb-3 flex gap-6 text-xs text-muted">
        <span className="flex items-center gap-2"><svg width="24" height="4" aria-hidden="true"><line x1="0" x2="24" y1="2" y2="2" stroke="var(--brand)" strokeWidth="2" /></svg>This year</span>
        <span className="flex items-center gap-2"><svg width="24" height="4" aria-hidden="true"><line x1="0" x2="24" y1="2" y2="2" stroke="#B08D57" strokeWidth="2" strokeDasharray="4 3" /></svg>Last year</span>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Room nights on the books by days before the window opens, this year and last"
        onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => {
          const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
          const px = ((e.clientX - r.left) / r.width) * W;
          let best = 0;
          points.forEach((p, i) => { if (Math.abs(x(p.daysBefore) - px) < Math.abs(x(points[best].daysBefore) - px)) best = i; });
          setHover(best);
        }}
      >
        {ticks.map((v) => (
          <g key={v}>
            <line x1={left} x2={left + plotW} y1={y(v)} y2={y(v)} stroke="var(--line)" strokeWidth={1} />
            <text x={left - 6} y={y(v) + 4} textAnchor="end" fontSize={11} fill="var(--muted)">{v}</text>
          </g>
        ))}
        {[first, Math.round((first + last) / 2), last].map((d) => (
          <text key={d} x={x(d)} y={H - 8} textAnchor="middle" fontSize={11} fill="var(--muted)">{d === 0 ? 'Opens' : `${d} days before`}</text>
        ))}
        <path d={path('lastYearRoomNights')} fill="none" stroke="#B08D57" strokeWidth={2} strokeDasharray="6 4" />
        <path d={path('roomNights')} fill="none" stroke="var(--brand)" strokeWidth={2} />
        <text x={x(end.daysBefore) + 8} y={y(end.roomNights) + 4} fontSize={12} fill="var(--ink)">This year {end.roomNights}</text>
        <text x={x(end.daysBefore) + 8} y={y(end.lastYearRoomNights) + (Math.abs(y(end.lastYearRoomNights) - y(end.roomNights)) < 14 ? 18 : 4)} fontSize={12} fill="var(--muted)">Last year {end.lastYearRoomNights}</text>
        {h && (
          <g>
            <line x1={x(h.daysBefore)} x2={x(h.daysBefore)} y1={top} y2={top + plotH} stroke="var(--muted)" strokeWidth={1} />
            <circle cx={x(h.daysBefore)} cy={y(h.roomNights)} r={4} fill="var(--brand)" stroke="var(--card)" strokeWidth={2} />
            <circle cx={x(h.daysBefore)} cy={y(h.lastYearRoomNights)} r={4} fill="#B08D57" stroke="var(--card)" strokeWidth={2} />
          </g>
        )}
      </svg>
      {h && (
        <div className="pointer-events-none absolute left-12 top-8 border border-line bg-card px-4 py-3 text-sm">
          <p className="font-medium">{h.daysBefore === 0 ? 'The day it opens' : `${h.daysBefore} days before`} ({shortDate(h.asOf)})</p>
          <p className="text-muted">This year: {nightsLabel(h.roomNights)}, {rand(h.revenueCents)}</p>
          <p className="text-muted">Last year: {nightsLabel(h.lastYearRoomNights)}, {rand(h.lastYearRevenueCents)}</p>
        </div>
      )}
      <details className="mt-4">
        <summary className={`${label} cursor-pointer`}>Show as a table</summary>
        <table className="mt-4 w-full text-sm">
          <thead><tr className={label}><th className="py-2 text-left">Days before</th><th className="text-left">As of</th><th className="text-right">This year</th><th className="text-right">Last year</th></tr></thead>
          <tbody>
            {points.filter((p, i) => i === points.length - 1 || p.daysBefore % 7 === 0).map((p) => (
              <tr key={p.daysBefore} className="border-t border-line">
                <td className="py-2">{p.daysBefore}</td><td>{shortDate(p.asOf)}</td><td className="text-right">{p.roomNights}</td><td className="text-right">{p.lastYearRoomNights}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}
