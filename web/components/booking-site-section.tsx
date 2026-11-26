'use client';
import { useEffect, useState } from 'react';
import { Button, Field, Notice } from '@/components/ui';
import { claims } from '@/lib/api';
import { bookingSettings, SITE_PAYMENT_LABELS, SitePayment, SiteSettings } from '@/lib/booking';

const EDITORS = ['vendor_owner', 'manager'];
const READERS = [...EDITORS, 'front_desk'];

type Draft = {
  enabled: boolean; slug: string; domain: string; headline: string; intro: string; brandColor: string; terms: string;
  payment: SitePayment; holdMinutes: number; minLeadDays: number; maxAdvanceDays: number;
};
const draftOf = (s: SiteSettings): Draft => ({
  enabled: s.enabled, slug: s.slug, domain: s.domain ?? '', headline: s.headline ?? '', intro: s.intro ?? '',
  brandColor: s.brandColor ?? '', terms: s.terms ?? '', payment: s.payment, holdMinutes: s.holdMinutes,
  minLeadDays: s.minLeadDays, maxAdvanceDays: s.maxAdvanceDays,
});

/**
 * The property's direct booking site, on the property page: whether it is
 * online, where guests find it, and how it looks and takes money. The desk
 * may look; owners and managers change it.
 */
export default function BookingSiteSection({ propertyId }: { propertyId: string }) {
  const [s, setS] = useState<SiteSettings | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [canEdit, setCanEdit] = useState(false);

  useEffect(() => {
    const roles = claims()?.roles ?? [];
    setCanEdit(roles.some((r) => EDITORS.includes(r)));
    // Housekeeping and maintenance open this page for rooms; the site is not theirs, and the API would refuse them.
    if (!roles.some((r) => READERS.includes(r))) return;
    bookingSettings.get(propertyId).then(setS).catch((e) => setErr(e.message));
  }, [propertyId]);

  const save = async (patch: Partial<Draft>) => {
    setBusy(true); setErr('');
    try {
      const d = { ...(draft ?? (s ? draftOf(s) : {})), ...patch } as Draft;
      const next = await bookingSettings.save(propertyId, {
        enabled: d.enabled, slug: d.slug, domain: d.domain.trim() || null, headline: d.headline, intro: d.intro,
        brandColor: d.brandColor.trim() || null, terms: d.terms, payment: d.payment, holdMinutes: d.holdMinutes,
        minLeadDays: d.minLeadDays, maxAdvanceDays: d.maxAdvanceDays,
      });
      setS(next);
      setDraft(null);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  if (!s) return err ? <section className="mt-14"><Notice>{err}</Notice></section> : null;
  const set = (patch: Partial<Draft>) => setDraft({ ...(draft as Draft), ...patch });

  return (
    <section className="mt-14" aria-labelledby="site-h">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 id="site-h" className="font-display text-4xl font-light">Booking site</h2>
          <p className="mt-2 text-sm text-muted">
            {s.enabled ? 'Online. Guests can search, book and pay.' : 'Switched off. Guests cannot book online.'}
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <a href={s.preview} target="_blank" rel="noreferrer" className="inline-flex items-center border border-line bg-card px-5 py-3 text-xs font-medium uppercase tracking-[0.18em] hover:border-ink">Preview</a>
          {canEdit && !draft && <Button variant="quiet" onClick={() => setDraft(draftOf(s))}>Edit</Button>}
          {canEdit && !draft && <Button loading={busy} onClick={() => save({ enabled: !s.enabled })}>{s.enabled ? 'Take offline' : 'Put online'}</Button>}
        </div>
      </div>

      {err && <div className="mt-6"><Notice>{err}</Notice></div>}
      {s.warnings.map((w) => <div key={w} className="mt-4"><Notice tone="info">{w}</Notice></div>)}

      {!draft && (
        <dl className="card mt-6 grid gap-6 p-8 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <dt className="text-[11px] uppercase tracking-[0.16em] text-muted">Where guests find it</dt>
            <dd className="mt-2 space-y-1 text-[15px]">{s.addresses.map((a) => <p key={a} className="break-all">{a}</p>)}</dd>
          </div>
          <div>
            <dt className="text-[11px] uppercase tracking-[0.16em] text-muted">Securing a booking</dt>
            <dd className="mt-1 text-[15px]">{SITE_PAYMENT_LABELS[s.payment]}</dd>
          </div>
          <div>
            <dt className="text-[11px] uppercase tracking-[0.16em] text-muted">Room held while the guest pays</dt>
            <dd className="mt-1 text-[15px]">{s.holdMinutes} minutes</dd>
          </div>
          {s.dns && (
            <div className="sm:col-span-2">
              <dt className="text-[11px] uppercase tracking-[0.16em] text-muted">For your own domain</dt>
              <dd className="mt-1 text-sm leading-relaxed text-muted">
                At your domain registrar, point {[s.dns.host, ...s.dns.also].join(' and ')} at {s.dns.pointTo} (a CNAME, or an A record for the bare domain).
                The secure certificate is issued automatically on the first visit.
              </dd>
            </div>
          )}
        </dl>
      )}

      {draft && (
        <form onSubmit={(e) => { e.preventDefault(); save({}); }} className="card mt-6 space-y-6 p-8">
          <div className="grid gap-6 md:grid-cols-2">
            <Field label="Web address name" htmlFor="bs-slug" hint="Used when one business runs several properties: ?property=…">
              <input id="bs-slug" className="input" value={draft.slug} maxLength={60} required onChange={(e) => set({ slug: e.target.value })} />
            </Field>
            <Field label="Your own domain" htmlFor="bs-domain" hint="Optional, e.g. kloofhouse.co.za. Leave empty to use the Suave address.">
              <input id="bs-domain" className="input" value={draft.domain} maxLength={253} placeholder="kloofhouse.co.za" onChange={(e) => set({ domain: e.target.value })} />
            </Field>
            <div className="md:col-span-2">
              <Field label="Headline" htmlFor="bs-head" hint="The first line a guest reads. Empty shows “Stay at …”.">
                <input id="bs-head" className="input" value={draft.headline} maxLength={160} onChange={(e) => set({ headline: e.target.value })} />
              </Field>
            </div>
            <div className="md:col-span-2">
              <Field label="Introduction" htmlFor="bs-intro" hint="Empty shows the property's description.">
                <textarea id="bs-intro" className="input min-h-[110px]" value={draft.intro} maxLength={2000} onChange={(e) => set({ intro: e.target.value })} />
              </Field>
            </div>
            <Field label="Brand colour" htmlFor="bs-colour" hint="Six hex digits for the top bar and buttons. Empty uses your theme.">
              <input id="bs-colour" className="input" value={draft.brandColor} maxLength={7} placeholder="#1F2A24" onChange={(e) => set({ brandColor: e.target.value })} />
            </Field>
            <Field label="Securing a booking" htmlFor="bs-pay">
              <select id="bs-pay" className="input" value={draft.payment} onChange={(e) => set({ payment: e.target.value as SitePayment })}>
                {(Object.keys(SITE_PAYMENT_LABELS) as SitePayment[]).map((p) => <option key={p} value={p}>{SITE_PAYMENT_LABELS[p]}</option>)}
              </select>
            </Field>
            <Field label="Hold while paying (minutes)" htmlFor="bs-hold">
              <input id="bs-hold" type="number" className="input" min={10} max={120} value={draft.holdMinutes} onChange={(e) => set({ holdMinutes: Number(e.target.value) })} />
            </Field>
            <Field label="Notice needed (days)" htmlFor="bs-lead" hint="0 sells tonight.">
              <input id="bs-lead" type="number" className="input" min={0} max={30} value={draft.minLeadDays} onChange={(e) => set({ minLeadDays: Number(e.target.value) })} />
            </Field>
            <Field label="Bookable ahead (days)" htmlFor="bs-ahead">
              <input id="bs-ahead" type="number" className="input" min={30} max={730} value={draft.maxAdvanceDays} onChange={(e) => set({ maxAdvanceDays: Number(e.target.value) })} />
            </Field>
            <div className="md:col-span-2">
              <Field label="Booking terms" htmlFor="bs-terms" hint="House rules and terms the guest accepts before paying.">
                <textarea id="bs-terms" className="input min-h-[140px]" value={draft.terms} maxLength={8000} onChange={(e) => set({ terms: e.target.value })} />
              </Field>
            </div>
          </div>
          <label className="flex items-center gap-3 text-sm">
            <input type="checkbox" checked={draft.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
            Online
          </label>
          <div className="flex gap-3">
            <Button type="submit" loading={busy}>Save booking site</Button>
            <Button type="button" variant="quiet" onClick={() => setDraft(null)}>Cancel</Button>
          </div>
        </form>
      )}
    </section>
  );
}
