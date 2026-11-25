'use client';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Notice } from '@/components/ui';
import { inventory, PropertySummary } from '@/lib/inventory';
import {
  CHANNEL_LABELS, GuestChannel, GUEST_CHANNELS, Message, messaging, Template, Thread, ThreadSummary,
} from '@/lib/messaging';

const stamp = (iso: string) =>
  new Intl.DateTimeFormat('en-ZA', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Africa/Johannesburg' }).format(new Date(iso));
const shortDate = (iso: string) =>
  new Intl.DateTimeFormat('en-ZA', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));

type Show = 'open' | 'unread' | 'closed' | 'all';
const SHOWS: { value: Show; label: string }[] = [
  { value: 'open', label: 'Open' }, { value: 'unread', label: 'Unread' }, { value: 'closed', label: 'Closed' }, { value: 'all', label: 'All' },
];

/**
 * The guest inbox: one thread per guest per property, holding what was sent
 * (by hand or by automation), what the guest wrote back, and the desk's own
 * notes. Opened with ?c=<thread>, or ?reservation=<id> / ?guest=<id> from a
 * booking or profile, which finds or starts the thread.
 */
export default function InboxPage() {
  const [properties, setProperties] = useState<PropertySummary[] | null>(null);
  const [propertyId, setPropertyId] = useState('');
  const [show, setShow] = useState<Show>('open');
  const [search, setSearch] = useState('');
  const [threads, setThreads] = useState<ThreadSummary[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const c = params.get('c'), reservation = params.get('reservation'), guest = params.get('guest');
    inventory.properties().then(async (ps) => {
      setProperties(ps);
      const first = ps.find((p) => p.status === 'active') ?? ps[0];
      let pid = first?.id ?? '';
      try {
        if (reservation || guest) {
          const t = await messaging.start(reservation ? { reservationId: reservation } : { guestId: guest!, propertyId: params.get('property') ?? pid });
          pid = t.propertyId; setOpenId(t.id);
        } else if (c) setOpenId(c);
      } catch (e: any) { setErr(e.message); }
      setPropertyId(pid);
    }).catch((e) => setErr(e.message));
  }, []);

  const load = useCallback(async () => {
    if (!propertyId) return;
    try { setThreads(await messaging.inbox(propertyId, show, search)); } catch (e: any) { setErr(e.message); }
  }, [propertyId, show, search]);

  useEffect(() => { const t = setTimeout(load, search ? 250 : 0); return () => clearTimeout(t); }, [load, search]);
  // Replies arrive by webhook; a minute is soon enough for a desk.
  useEffect(() => { const t = setInterval(load, 60_000); return () => clearInterval(t); }, [load]);

  const select = (id: string | null) => {
    setOpenId(id);
    const url = id ? `/inbox?c=${id}` : '/inbox';
    window.history.replaceState(null, '', url);
  };

  return (
    <div className="mx-auto max-w-6xl">
      <div className="flex flex-wrap items-end justify-between gap-6">
        <div>
          <p className="text-xs uppercase tracking-[0.2em] text-muted">Inbox</p>
          <h1 className="mt-3 font-display text-4xl font-light leading-tight sm:text-5xl">Guest <em>correspondence</em></h1>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {properties && properties.length > 1 && (
            <select aria-label="Property" className="input w-56" value={propertyId} onChange={(e) => { setPropertyId(e.target.value); select(null); }}>
              {properties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          )}
          <Link href="/inbox/templates" className="border border-line bg-card px-5 py-3 text-xs font-medium uppercase tracking-[0.18em] text-ink hover:border-ink">Templates</Link>
        </div>
      </div>

      {err && <div className="mt-6"><Notice>{err}</Notice></div>}

      <div className="mt-8 grid gap-6 lg:grid-cols-[22rem_1fr]">
        <section className={openId ? 'hidden lg:block' : ''} aria-label="Conversations">
          <div className="flex gap-4 border-b border-line">
            {SHOWS.map((s) => (
              <button key={s.value} onClick={() => setShow(s.value)}
                className={`-mb-px border-b-2 pb-2 text-[12px] uppercase tracking-[0.16em] ${show === s.value ? 'border-brass text-ink' : 'border-transparent text-muted hover:text-ink'}`}>
                {s.label}
              </button>
            ))}
          </div>
          <input aria-label="Search guests" className="input mt-4" placeholder="Name, email or phone" value={search} onChange={(e) => setSearch(e.target.value)} />
          {threads && threads.length === 0 && <p className="mt-6 text-sm text-muted">No conversations here.</p>}
          <ul className="mt-4 divide-y divide-line border border-line bg-card">
            {threads?.map((t) => (
              <li key={t.id}>
                <button onClick={() => select(t.id)} className={`block w-full px-4 py-4 text-left hover:bg-tint ${openId === t.id ? 'bg-tint' : ''}`}>
                  <div className="flex items-baseline justify-between gap-3">
                    <span className={`truncate font-display text-xl ${t.unread ? 'font-normal' : 'font-light'}`}>
                      {t.unread && <span aria-label="Unread" className="mr-2 inline-block h-2 w-2 bg-brass align-middle" />}
                      {t.guestName}{t.vip && <span className="ml-2 text-[10px] uppercase tracking-[0.18em] text-clay">VIP</span>}
                    </span>
                    {t.lastMessageAt && <span className="shrink-0 text-[11px] text-muted">{stamp(t.lastMessageAt)}</span>}
                  </div>
                  {t.lastMessagePreview && <p className="mt-1 line-clamp-2 text-[13px] text-muted">{t.lastMessagePreview}</p>}
                  <p className="mt-1 text-[11px] uppercase tracking-[0.14em] text-muted">
                    {[t.nextReference && t.nextCheckIn ? `${t.nextReference} · ${shortDate(t.nextCheckIn)}` : null, t.failed ? `${t.failed} not delivered` : null].filter(Boolean).join(' · ')}
                  </p>
                </button>
              </li>
            ))}
          </ul>
        </section>

        <section aria-label="Conversation" className={openId ? '' : 'hidden lg:block'}>
          {openId
            ? <ThreadView key={openId} id={openId} propertyId={propertyId} onBack={() => select(null)} onChanged={load} />
            : <div className="card p-8"><p className="font-display text-3xl font-light">Choose a conversation.</p>
                <p className="mt-2 text-sm text-muted">To write to a guest who has none yet, open their booking or profile and choose Message.</p></div>}
        </section>
      </div>
    </div>
  );
}

function ThreadView({ id, propertyId, onBack, onChanged }: { id: string; propertyId: string; onBack: () => void; onChanged: () => void }) {
  const [t, setT] = useState<Thread | null>(null);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [err, setErr] = useState('');
  const [mode, setMode] = useState<'message' | 'note'>('message');
  const [channel, setChannel] = useState<'auto' | GuestChannel>('auto');
  const [templateId, setTemplateId] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [reservationId, setReservationId] = useState('');
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const th = await messaging.thread(id);
      setT(th); setErr('');
      await messaging.read(id).catch(() => {});
    } catch (e: any) { setErr(e.message); }
  }, [id]);
  useEffect(() => { load().then(onChanged); }, [load]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const pid = t?.propertyId ?? propertyId;
    if (pid) messaging.templates(pid).then((ts) => setTemplates(ts.filter((x) => x.active))).catch(() => {});
  }, [t?.propertyId, propertyId]);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [t?.messages.length]);

  const pick = (tid: string) => {
    setTemplateId(tid);
    const tpl = templates.find((x) => x.id === tid);
    if (tpl) { setSubject(tpl.subject); setBody(tpl.body); }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr('');
    try {
      const r = reservationId || undefined;
      if (mode === 'note') await messaging.note(id, { body, reservationId: r });
      else {
        const m = await messaging.send(id, { body, subject: subject || undefined, channel, templateId: templateId || undefined, reservationId: r });
        if (m.status === 'failed') setErr(`Not delivered: ${m.error ?? 'no channel could take it.'}`);
      }
      setBody(''); setSubject(''); setTemplateId('');
      await load(); onChanged();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const toggle = async () => {
    if (!t) return;
    try { await messaging.setStatus(id, t.status === 'open' ? 'closed' : 'open'); await load(); onChanged(); } catch (e: any) { setErr(e.message); }
  };

  const available = useMemo(() => GUEST_CHANNELS.filter((c) => t?.channelsConfigured.includes(c)), [t]);

  if (!t) return err ? <Notice>{err}</Notice> : <p className="text-sm text-muted">Loading…</p>;
  const emailish = channel === 'email' || (channel === 'auto' && !!t.guest.email);

  return (
    <div className="card flex flex-col">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line p-5 md:p-6">
        <div className="min-w-0">
          <button onClick={onBack} className="mb-2 text-[11px] uppercase tracking-[0.16em] text-muted hover:text-ink lg:hidden">← All conversations</button>
          <h2 className="font-display text-3xl font-light">{t.guest.name}{t.guest.vip && <span className="ml-3 align-middle text-[11px] uppercase tracking-[0.18em] text-clay">VIP</span>}</h2>
          <p className="mt-1 text-[13px] text-muted">{[t.guest.email, t.guest.phone].filter(Boolean).join(' · ') || 'No email or phone on file'}</p>
          {t.stays.length > 0 && (
            <p className="mt-1 text-[12px] text-muted">
              {t.stays.slice(0, 3).map((s) => `${s.reference} ${shortDate(s.checkIn)}–${shortDate(s.checkOut)} ${s.roomName}`).join(' · ')}
            </p>
          )}
        </div>
        <div className="flex gap-2">
          <Link href={`/guests/${t.guest.id}`} className="border border-line px-3 py-2 text-[11px] uppercase tracking-[0.16em] text-muted hover:border-ink hover:text-ink">Profile</Link>
          <Button variant="quiet" className="px-3 py-2" onClick={toggle}>{t.status === 'open' ? 'Close' : 'Reopen'}</Button>
        </div>
      </header>

      <ol className="max-h-[60vh] space-y-4 overflow-y-auto p-5 md:p-6">
        {t.messages.length === 0 && <li className="text-sm text-muted">Nothing said yet.</li>}
        {t.messages.map((m) => <Bubble key={m.id} m={m} />)}
        <div ref={end} />
      </ol>

      <form onSubmit={submit} className="space-y-3 border-t border-line p-5 md:p-6">
        {err && <Notice>{err}</Notice>}
        <div className="flex flex-wrap items-center gap-4 text-[12px] uppercase tracking-[0.16em]">
          {(['message', 'note'] as const).map((m) => (
            <button type="button" key={m} onClick={() => setMode(m)}
              className={`border-b-2 pb-1 ${mode === m ? 'border-brass text-ink' : 'border-transparent text-muted hover:text-ink'}`}>
              {m === 'message' ? 'Message the guest' : 'Internal note'}
            </button>
          ))}
        </div>
        {mode === 'message' && (
          <div className="grid gap-3 sm:grid-cols-2">
            <select aria-label="Template" className="input" value={templateId} onChange={(e) => pick(e.target.value)}>
              <option value="">No template</option>
              {templates.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
            <select aria-label="Send by" className="input" value={channel} onChange={(e) => setChannel(e.target.value as 'auto' | GuestChannel)}>
              <option value="auto">Best channel for this guest</option>
              {GUEST_CHANNELS.map((c) => <option key={c} value={c} disabled={!available.includes(c)}>{CHANNEL_LABELS[c]}{available.includes(c) ? '' : ' (not set up)'}</option>)}
            </select>
          </div>
        )}
        {mode === 'message' && emailish && (
          <input aria-label="Subject" className="input" placeholder="Subject (email only)" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} />
        )}
        <textarea aria-label={mode === 'note' ? 'Note' : 'Message'} className="input min-h-[8rem]" value={body} onChange={(e) => setBody(e.target.value)} maxLength={4000}
          placeholder={mode === 'note' ? 'Only staff see notes.' : 'Placeholders such as {{guest_first_name}} are filled in when it is sent.'} />
        {t.stays.length > 1 && (
          <select aria-label="About the stay" className="input" value={reservationId} onChange={(e) => setReservationId(e.target.value)}>
            <option value="">About their current or next stay</option>
            {t.stays.map((s) => <option key={s.id} value={s.id}>{s.reference} · {shortDate(s.checkIn)} to {shortDate(s.checkOut)}</option>)}
          </select>
        )}
        {mode === 'message' && channel === 'whatsapp' && !t.whatsappWindowOpen && (
          <p className="text-[12px] text-muted">The guest has not written on WhatsApp in the last 24 hours, so WhatsApp only accepts a template with an approved WhatsApp name.</p>
        )}
        <Button type="submit" loading={busy} disabled={!body.trim()}>{mode === 'note' ? 'Add note' : 'Send'}</Button>
      </form>
    </div>
  );
}

function Bubble({ m }: { m: Message }) {
  const out = m.direction === 'out', note = m.direction === 'note';
  const look = note ? 'bg-hold border-hold' : out ? 'bg-card border-line ml-auto' : 'bg-bone border-line';
  const who = note ? `Note${m.authorName ? ` by ${m.authorName}` : ''}`
    : out ? (m.automation ? `Automatic: ${m.templateName ?? 'template'}` : m.authorName ?? 'Sent') : 'Guest';
  return (
    <li className={`max-w-[85%] border p-4 ${look}`}>
      <p className="text-[11px] uppercase tracking-[0.14em] text-muted">
        {[who, m.channel && m.channel !== 'note' ? CHANNEL_LABELS[m.channel] : null, stamp(m.sentAt ?? m.createdAt)].filter(Boolean).join(' · ')}
      </p>
      {m.subject && !note && <p className="mt-2 text-[13px] font-medium">{m.subject}</p>}
      <p className="mt-2 whitespace-pre-line text-[14px] leading-relaxed">{m.body}</p>
      {m.status === 'failed' && <p className="mt-2 text-[12px] text-danger">Not delivered{m.error ? `: ${m.error}` : ''}</p>}
      {m.status === 'sending' && <p className="mt-2 text-[12px] text-muted">Sending…</p>}
      {out && m.status === 'sent' && m.attempts.some((a) => !a.ok) && (
        <p className="mt-2 text-[12px] text-muted">Sent by {CHANNEL_LABELS[m.channel as GuestChannel]} after {m.attempts.filter((a) => !a.ok).map((a) => `${CHANNEL_LABELS[a.channel]} (${a.error})`).join(', ')}</p>
      )}
    </li>
  );
}
