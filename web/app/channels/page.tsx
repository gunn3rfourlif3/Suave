'use client';
import { useCallback, useEffect, useState } from 'react';
import { Button, Field, Notice } from '@/components/ui';
import { inventory, PropertySummary } from '@/lib/inventory';
import { shortDate } from '@/lib/rates';
import {
  EXPORT_LABELS, ExportChannel, FEED_SOURCES, FeedSource, ical, IcalFeed, IcalOverview, IcalRoom, SOURCE_LABELS, sourceFromUrl,
  syncSummary,
} from '@/lib/ical';

const label = 'text-[11px] font-medium uppercase tracking-[0.18em] text-muted';
const link = 'text-xs uppercase tracking-[0.16em] text-muted hover:text-ink disabled:opacity-50';
const when = (s: string | null) =>
  s ? new Date(s).toLocaleString('en-ZA', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';

/**
 * Channel calendars: what each room tells Airbnb and Booking.com, what they
 * tell Suave, and the clashes a person has to sort out. Conflicts come
 * first, because each one is two guests who think they have the same room.
 */
export default function ChannelsPage() {
  const [properties, setProperties] = useState<PropertySummary[] | null>(null);
  const [propertyId, setPropertyId] = useState('');
  const [o, setO] = useState<IcalOverview | null>(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');

  useEffect(() => {
    inventory.properties().then((list) => {
      setProperties(list);
      const first = list.find((p) => p.status === 'active') ?? list[0];
      if (first) setPropertyId(first.id);
    }).catch((e) => setErr(e.message));
  }, []);

  const load = useCallback(async () => {
    if (!propertyId) return;
    try { setO(await ical.overview(propertyId)); setErr(''); } catch (e: any) { setErr(e.message); }
  }, [propertyId]);
  useEffect(() => { load(); }, [load]);

  const act = useCallback(async (fn: () => Promise<string | void>) => {
    setErr(''); setMsg('');
    try { const m = await fn(); if (m) setMsg(m); } catch (e: any) { setErr(e.message); } finally { await load(); }
  }, [load]);

  return (
    <div className="max-w-6xl">
      <div className="flex flex-wrap items-end justify-between gap-6">
        <div>
          <p className="text-xs uppercase tracking-[0.2em] text-muted">Channels</p>
          <h1 className="mt-3 font-display text-5xl font-light leading-tight">{o ? o.property.name : 'Channels'}</h1>
          <p className="mt-2 max-w-2xl text-[15px] text-muted">
            Each room shares its calendar with Airbnb and Booking.com, and reads theirs back every half hour. A booking made there
            closes the room here; one that clashes is held for you below, never booked twice.
          </p>
        </div>
        {properties && properties.length > 1 && (
          <Field label="Property" htmlFor="c-prop">
            <select id="c-prop" className="input w-64" value={propertyId} onChange={(e) => setPropertyId(e.target.value)}>
              {properties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
        )}
      </div>

      {err && <div className="mt-8"><Notice>{err}</Notice></div>}
      {msg && <div className="mt-8"><Notice tone="info">{msg}</Notice></div>}
      {properties?.length === 0 && <div className="card mt-10 p-10"><p className="font-display text-3xl font-light">Add a property and its rooms first.</p></div>}
      {!o && !err && properties?.length !== 0 && <p className="mt-10 text-sm text-muted">Loading calendars…</p>}

      {o && (
        <>
          <Conflicts o={o} act={act} />
          <section className="mt-14">
            <h2 className="font-display text-3xl font-light">Rooms</h2>
            <div className="mt-6 space-y-6">
              {o.rooms.map((r) => (
                <RoomCard key={r.id} room={r} feeds={o.feeds.filter((f) => f.roomId === r.id)} canManage={o.canManage} act={act} />
              ))}
              {!o.rooms.length && <p className="text-sm text-muted">This property has no rooms yet.</p>}
            </div>
          </section>
        </>
      )}
    </div>
  );
}

type Act = (fn: () => Promise<string | void>) => Promise<void>;

function Conflicts({ o, act }: { o: IcalOverview; act: Act }) {
  if (!o.conflicts.length) return null;
  return (
    <section className="mt-12">
      <h2 className="font-display text-3xl font-light">
        {o.conflicts.length === 1 ? 'One clash needs you' : `${o.conflicts.length} clashes need you`}
      </h2>
      <p className="mt-2 text-sm text-muted">
        A channel has a stay on nights another booking holds. Move one of them (or cancel it on the channel), then sync again.
        Dismiss only when you have dealt with it.
      </p>
      <ul className="mt-6 space-y-4">
        {o.conflicts.map((c) => (
          <li key={c.id} className="card border-l-4 border-l-clay p-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <p className={label}>{c.sourceLabel} · {c.roomName}</p>
                <p className="mt-2 font-display text-2xl font-light">
                  {shortDate(c.checkIn)} – {shortDate(c.checkOut)}
                  <span className="ml-3 text-base text-muted">{c.kind === 'reservation' ? 'a booking' : 'closed dates'}{c.summary ? ` (“${c.summary}”)` : ''}</span>
                </p>
                {c.withReference && (
                  <p className="mt-2 text-sm">
                    In the way: <span className="font-medium">{c.withReference}</span>, {c.withGuestName}, {shortDate(c.withCheckIn)} – {shortDate(c.withCheckOut)}
                  </p>
                )}
                {c.note && <p className="mt-2 text-sm text-muted">{c.note}</p>}
              </div>
              <div className="flex gap-4">
                <button className={link} onClick={() => act(async () => syncSummary(await ical.sync(c.feedId)))}>Sync again</button>
                {!c.reservationId && <button className={link} onClick={() => act(async () => { await ical.dismiss(c.id); return 'Dismissed.'; })}>Dismiss</button>}
              </div>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function RoomCard({ room, feeds, canManage, act }: { room: IcalRoom; feeds: IcalFeed[]; canManage: boolean; act: Act }) {
  const [exports, setExports] = useState(room.exports);
  const [confirmRotate, setConfirmRotate] = useState(false);
  useEffect(() => setExports(room.exports), [room.exports]);

  return (
    <div className="card p-6 sm:p-8">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h3 className="font-display text-2xl font-light">{room.name}</h3>
        <p className={label}>{room.roomTypeName}{room.active ? '' : ' · off sale'}</p>
      </div>

      <div className="mt-6 grid gap-10 lg:grid-cols-2">
        <div>
          <p className={label}>Suave&apos;s calendar for the channels</p>
          {exports ? (
            <div className="mt-4 space-y-4">
              {(['airbnb', 'booking_com', 'all'] as ExportChannel[]).map((c) => <ExportRow key={c} channel={c} url={exports[c]} />)}
              <p className="text-xs leading-relaxed text-muted">
                Each address leaves out the bookings that came from that channel, so nothing is sent back where it came from.
                Guest names are never shared, only &ldquo;Reserved&rdquo;.
              </p>
              {confirmRotate ? (
                <p className="text-sm">
                  The old addresses stop working and each channel must be given the new one.{' '}
                  <button className={`${link} text-danger`} onClick={() => act(async () => {
                    const r = await ical.rotate(room.id);
                    setExports(r.exports);
                    setConfirmRotate(false);
                    return `${room.name} has new calendar addresses. Give them to each channel.`;
                  })}>Replace them</button>{' '}
                  <button className={link} onClick={() => setConfirmRotate(false)}>Keep</button>
                </p>
              ) : (
                <button className={link} onClick={() => setConfirmRotate(true)}>New addresses</button>
              )}
            </div>
          ) : (
            <p className="mt-4 text-sm text-muted">An owner or manager sets up the addresses the channels read.</p>
          )}
        </div>

        <div>
          <p className={label}>Channel calendars Suave reads</p>
          <ul className="mt-4 space-y-4">
            {feeds.map((f) => <FeedRow key={f.id} f={f} canManage={canManage} act={act} />)}
            {!feeds.length && <li className="text-sm text-muted">None yet.</li>}
          </ul>
          {canManage && <AddFeed roomId={room.id} act={act} />}
        </div>
      </div>
    </div>
  );
}

function ExportRow({ channel, url }: { channel: ExportChannel; url: string }) {
  const [copied, setCopied] = useState(false);
  const id = `x-${channel}-${url.slice(-8)}`;
  const copy = async () => {
    try { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* select it by hand */ }
  };
  return (
    <Field label={EXPORT_LABELS[channel].label} htmlFor={id} hint={EXPORT_LABELS[channel].hint}>
      <div className="flex gap-2">
        <input id={id} className="input font-mono text-xs" readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
        <Button variant="quiet" type="button" onClick={copy}>{copied ? 'Copied' : 'Copy'}</Button>
      </div>
    </Field>
  );
}

function FeedRow({ f, canManage, act }: { f: IcalFeed; canManage: boolean; act: Act }) {
  const healthy = f.lastStatus === 'ok';
  return (
    <li className={`border border-line p-4 ${f.enabled ? '' : 'opacity-60'}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="font-medium">{f.name || f.sourceLabel}{f.name ? <span className="ml-2 text-sm text-muted">{f.sourceLabel}</span> : null}</p>
        <p className={`text-xs ${f.lastStatus === 'error' ? 'text-danger' : 'text-muted'}`}>
          {!f.enabled ? 'Switched off' : f.lastStatus === 'error' ? 'Not reading' : healthy ? `Read ${when(f.lastSyncedAt)}` : 'Not read yet'}
        </p>
      </div>
      <p className="mt-1 break-all font-mono text-xs text-muted">{f.url}</p>
      {f.lastStatus === 'error' && f.lastError && <p className="mt-2 text-sm text-danger">{f.lastError}</p>}
      <p className="mt-2 text-sm text-muted">
        {f.booked} booking{f.booked === 1 ? '' : 's'} imported
        {f.conflicts ? <span className="text-clay"> · {f.conflicts} clash{f.conflicts === 1 ? '' : 'es'}</span> : null}
        {f.echoes ? ` · ${f.echoes} of Suave's own nights seen back` : ''}
      </p>
      <div className="mt-3 flex flex-wrap gap-4">
        {f.enabled && <button className={link} onClick={() => act(async () => syncSummary(await ical.sync(f.id)))}>Sync now</button>}
        {canManage && (
          <button className={link} onClick={() => act(async () => { await ical.updateFeed(f.id, { enabled: !f.enabled }); })}>
            {f.enabled ? 'Switch off' : 'Switch on'}
          </button>
        )}
      </div>
    </li>
  );
}

function AddFeed({ roomId, act }: { roomId: string; act: Act }) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [source, setSource] = useState<FeedSource>('airbnb');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  if (!open) return <button className={`${link} mt-4`} onClick={() => setOpen(true)}>+ Add a channel calendar</button>;
  const id = `f-${roomId}`;
  return (
    <form
      className="mt-6 space-y-4 border-t border-line pt-6"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        await act(async () => {
          const r = await ical.addFeed({ roomId, source, url: url.trim(), name: name.trim() || undefined });
          setOpen(false); setUrl(''); setName('');
          return syncSummary(r.sync);
        });
        setBusy(false);
      }}
    >
      <Field label="Calendar address" htmlFor={`${id}-url`} hint="The channel's export (iCal) link for this room, starting https://.">
        <input
          id={`${id}-url`} className="input" required value={url} placeholder="https://www.airbnb.co.za/calendar/ical/…"
          onChange={(e) => {
            setUrl(e.target.value);
            const guess = sourceFromUrl(e.target.value);
            if (guess !== 'other') setSource(guess);
          }}
        />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Channel" htmlFor={`${id}-src`}>
          <select id={`${id}-src`} className="input" value={source} onChange={(e) => setSource(e.target.value as FeedSource)}>
            {FEED_SOURCES.map((s) => <option key={s} value={s}>{SOURCE_LABELS[s]}</option>)}
          </select>
        </Field>
        <Field label="Name (optional)" htmlFor={`${id}-name`}>
          <input id={`${id}-name`} className="input" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="Garden Suite listing" />
        </Field>
      </div>
      <div className="flex gap-3">
        <Button type="submit" loading={busy}>Add and read it</Button>
        <Button type="button" variant="quiet" onClick={() => setOpen(false)}>Cancel</Button>
      </div>
    </form>
  );
}
