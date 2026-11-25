'use client';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Field, Notice } from '@/components/ui';
import { claims } from '@/lib/api';
import { inventory, PropertySummary } from '@/lib/inventory';
import {
  CHANNEL_LABELS, GuestChannel, GUEST_CHANNELS, messaging, PLACEHOLDERS, Template, Trigger, TRIGGER_LABELS, TRIGGERS, whenLabel,
} from '@/lib/messaging';

const EDITORS = ['vendor_owner', 'manager'];
const BLANK = {
  name: '', trigger: 'manual' as Trigger, offsetDays: 0, sendHour: 9, purpose: 'service' as const, subject: '', body: '',
  channels: ['email'] as GuestChannel[], whatsappTemplate: '', active: true,
};
type Draft = Omit<typeof BLANK, 'purpose'> & { purpose: 'service' | 'marketing' };

/**
 * What the property says to guests, and when. Owners and managers edit;
 * the desk reads and previews. Automations run every ten minutes against
 * the property's own clock, and each goes to a stay at most once.
 */
export default function TemplatesPage() {
  const [properties, setProperties] = useState<PropertySummary[] | null>(null);
  const [propertyId, setPropertyId] = useState('');
  const [list, setList] = useState<Template[] | null>(null);
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [err, setErr] = useState('');
  const canEdit = useMemo(() => (claims()?.roles ?? []).some((r) => EDITORS.includes(r)), []);

  useEffect(() => {
    inventory.properties().then((ps) => {
      setProperties(ps);
      const first = ps.find((p) => p.status === 'active') ?? ps[0];
      if (first) setPropertyId(first.id);
    }).catch((e) => setErr(e.message));
  }, []);

  const load = useCallback(async () => {
    if (!propertyId) return;
    try { setList(await messaging.templates(propertyId)); setErr(''); } catch (e: any) { setErr(e.message); }
  }, [propertyId]);
  useEffect(() => { load(); }, [load]);

  return (
    <div className="mx-auto max-w-5xl">
      <div className="flex flex-wrap items-end justify-between gap-6">
        <div>
          <p className="text-xs uppercase tracking-[0.2em] text-muted"><Link href="/inbox" className="hover:text-ink">Inbox</Link> · Templates</p>
          <h1 className="mt-3 font-display text-4xl font-light leading-tight sm:text-5xl">What we <em>say</em>, and when</h1>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {properties && properties.length > 1 && (
            <select aria-label="Property" className="input w-56" value={propertyId} onChange={(e) => { setPropertyId(e.target.value); setEditing(null); }}>
              {properties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          )}
          {canEdit && editing === null && <Button onClick={() => setEditing('new')}>New template</Button>}
        </div>
      </div>

      {err && <div className="mt-6"><Notice>{err}</Notice></div>}

      {editing === 'new' && (
        <div className="mt-8"><TemplateForm propertyId={propertyId} onDone={() => { setEditing(null); load(); }} /></div>
      )}

      <ul className="mt-8 space-y-4">
        {list?.map((t) => editing === t.id
          ? <li key={t.id}><TemplateForm propertyId={propertyId} template={t} onDone={() => { setEditing(null); load(); }} /></li>
          : (
            <li key={t.id} className={`card p-5 md:p-6 ${t.active ? '' : 'opacity-60'}`}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="font-display text-2xl font-light">{t.name}</h2>
                  <p className="mt-1 text-[13px] text-muted">
                    {[whenLabel(t), t.channels.map((c) => CHANNEL_LABELS[c]).join(', then '), t.purpose === 'marketing' ? 'Marketing: only to guests who agreed' : null, t.active ? null : 'Switched off'].filter(Boolean).join(' · ')}
                  </p>
                </div>
                {canEdit && (
                  <div className="flex gap-2">
                    <Button variant="quiet" className="px-3 py-2" onClick={() => setEditing(t.id)}>Edit</Button>
                    <Button variant="quiet" className="px-3 py-2" onClick={() => messaging.updateTemplate(t.id, { active: !t.active }).then(load).catch((e) => setErr(e.message))}>
                      {t.active ? 'Switch off' : 'Switch on'}
                    </Button>
                  </div>
                )}
              </div>
              {t.subject && <p className="mt-3 text-[13px] font-medium">{t.subject}</p>}
              <p className="mt-2 line-clamp-4 whitespace-pre-line text-[14px] text-muted">{t.body}</p>
              <Preview id={t.id} />
            </li>
          ))}
      </ul>
    </div>
  );
}

function Preview({ id }: { id: string }) {
  const [html, setHtml] = useState<string | null>(null);
  const [err, setErr] = useState('');
  if (html) {
    return (
      <div className="mt-4 border-t border-line pt-4">
        {/* Sandboxed with no permissions: the preview is the email as sent, never a live page. */}
        <iframe title="Email preview" sandbox="" srcDoc={html} className="h-[28rem] w-full border border-line bg-bone" />
        <button className="mt-2 text-[11px] uppercase tracking-[0.16em] text-muted hover:text-ink" onClick={() => setHtml(null)}>Hide preview</button>
      </div>
    );
  }
  return (
    <div className="mt-3">
      <button className="text-[11px] uppercase tracking-[0.16em] text-muted hover:text-ink" onClick={() => messaging.preview(id).then((p) => setHtml(p.html)).catch((e) => setErr(e.message))}>
        Preview as a guest sees it
      </button>
      {err && <p className="mt-2 text-[12px] text-danger">{err}</p>}
    </div>
  );
}

function TemplateForm({ propertyId, template, onDone }: { propertyId: string; template?: Template; onDone: () => void }) {
  const [d, setD] = useState<Draft>(template
    ? { ...BLANK, ...template, whatsappTemplate: template.whatsappTemplate ?? '' }
    : BLANK);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));
  const timed = d.trigger === 'pre_arrival' || d.trigger === 'post_stay';

  const insert = (p: string) => {
    const el = bodyRef.current, token = `{{${p}}}`;
    if (!el) return set('body', d.body + token);
    const at = el.selectionStart ?? d.body.length;
    set('body', d.body.slice(0, at) + token + d.body.slice(el.selectionEnd ?? at));
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr('');
    const body = {
      name: d.name, trigger: d.trigger, offsetDays: timed ? d.offsetDays : 0, sendHour: d.sendHour, purpose: d.purpose,
      subject: d.subject, body: d.body, channels: d.channels, whatsappTemplate: d.whatsappTemplate.trim() || null, active: d.active,
    };
    try {
      if (template) await messaging.updateTemplate(template.id, body);
      else await messaging.createTemplate({ ...body, propertyId });
      onDone();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  return (
    <form onSubmit={save} className="card grid gap-5 p-6 md:grid-cols-2 md:p-8">
      {err && <div className="md:col-span-2"><Notice>{err}</Notice></div>}
      <Field label="Name" htmlFor="tp-name"><input id="tp-name" className="input" value={d.name} onChange={(e) => set('name', e.target.value)} required maxLength={80} /></Field>
      <Field label="Sent" htmlFor="tp-trigger">
        <select id="tp-trigger" className="input" value={d.trigger} onChange={(e) => set('trigger', e.target.value as Trigger)}>
          {TRIGGERS.map((t) => <option key={t} value={t}>{TRIGGER_LABELS[t]}</option>)}
        </select>
      </Field>
      {timed && (
        <Field label={d.trigger === 'pre_arrival' ? 'Days before arrival' : 'Days after departure'} htmlFor="tp-days" hint="0 means the day itself.">
          <input id="tp-days" type="number" min={0} max={60} className="input" value={d.offsetDays} onChange={(e) => set('offsetDays', Math.max(0, Math.min(60, Number(e.target.value) || 0)))} />
        </Field>
      )}
      {timed && (
        <Field label="At" htmlFor="tp-hour" hint="The property's own time.">
          <select id="tp-hour" className="input" value={d.sendHour} onChange={(e) => set('sendHour', Number(e.target.value))}>
            {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}
          </select>
        </Field>
      )}
      <Field label="Kind" htmlFor="tp-purpose" hint="Marketing goes only to guests who have agreed to it.">
        <select id="tp-purpose" className="input" value={d.purpose} onChange={(e) => set('purpose', e.target.value as Draft['purpose'])}>
          <option value="service">About their stay</option>
          <option value="marketing">Marketing</option>
        </select>
      </Field>
      <fieldset className="space-y-2">
        <legend className="text-[11px] font-medium uppercase tracking-[0.18em] text-muted">Channels, in order</legend>
        <div className="flex flex-wrap gap-4 pt-2 text-sm">
          {GUEST_CHANNELS.map((c) => (
            <label key={c} className="flex items-center gap-2">
              <input type="checkbox" checked={d.channels.includes(c)}
                onChange={(e) => set('channels', e.target.checked ? [...d.channels, c] : d.channels.filter((x) => x !== c))} />
              {CHANNEL_LABELS[c]}{d.channels.includes(c) ? ` (${d.channels.indexOf(c) + 1})` : ''}
            </label>
          ))}
        </div>
        <p className="text-xs text-muted">If the first cannot reach the guest, the next is tried.</p>
      </fieldset>
      {d.channels.includes('whatsapp') && (
        <div className="md:col-span-2">
          <Field label="Approved WhatsApp template name" htmlFor="tp-wa" hint="Needed to open a WhatsApp conversation; Meta must have approved it with {{1}} first name, {{2}} property and {{3}} the message.">
            <input id="tp-wa" className="input" value={d.whatsappTemplate} onChange={(e) => set('whatsappTemplate', e.target.value)} maxLength={120} />
          </Field>
        </div>
      )}
      <div className="md:col-span-2">
        <Field label="Subject (email)" htmlFor="tp-subject"><input id="tp-subject" className="input" value={d.subject} onChange={(e) => set('subject', e.target.value)} maxLength={200} /></Field>
      </div>
      <div className="md:col-span-2 space-y-2">
        <Field label="Message" htmlFor="tp-body"><textarea ref={bodyRef} id="tp-body" className="input min-h-[14rem]" value={d.body} onChange={(e) => set('body', e.target.value)} required maxLength={4000} /></Field>
        <div className="flex flex-wrap gap-2">
          {PLACEHOLDERS.map((p) => (
            <button type="button" key={p} onClick={() => insert(p)} className="border border-line px-2 py-1 text-[11px] text-muted hover:border-ink hover:text-ink">{`{{${p}}}`}</button>
          ))}
        </div>
      </div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={d.active} onChange={(e) => set('active', e.target.checked)} /> On</label>
      <div className="flex gap-3 md:col-span-2">
        <Button type="submit" loading={busy} disabled={!d.name.trim() || !d.body.trim() || !d.channels.length}>Save template</Button>
        <Button type="button" variant="quiet" onClick={onDone}>Cancel</Button>
      </div>
    </form>
  );
}
