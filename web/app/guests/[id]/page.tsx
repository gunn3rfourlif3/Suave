'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ReactNode, useCallback, useEffect, useState } from 'react';
import { Button, Field, Notice } from '@/components/ui';
import {
  callName, canRevealIdentity, CONSENT_METHODS, ConsentMethod, Guest, guests, ID_KINDS, IdKind, idKindLabel, Identity,
  MARKETING_WORDING, MONTH_NAMES, OCCASION_KINDS, OccasionKind, occasionLabel, RetentionPolicy, retentionSpan, Special,
  SPECIAL_CONSENT_WORDING,
} from '@/lib/guests';
import { rand, shortDate } from '@/lib/rates';
import { STATUS_BAR, STATUS_LABELS } from '@/lib/reservation-status';

const SPECIAL_FIELDS: { key: keyof Special; label: string; hint: string }[] = [
  { key: 'allergies', label: 'Allergies', hint: 'Food, medicine, bedding, pets.' },
  { key: 'dietary', label: 'Medical diet', hint: 'Coeliac, diabetic… A plain preference (vegetarian) belongs under preferences.' },
  { key: 'health', label: 'Health notes', hint: 'Only what the house needs to know to look after them.' },
  { key: 'accessibility', label: 'Accessibility', hint: 'Step-free access, a shower chair, a ground-floor room.' },
];

const Label = ({ children }: { children: ReactNode }) => <p className="text-[11px] uppercase tracking-[0.16em] text-muted">{children}</p>;

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="card p-8">
      <div className="flex items-baseline justify-between gap-4">
        <h2 className="font-display text-3xl font-light">{title}</h2>
        {action}
      </div>
      <div className="mt-5">{children}</div>
    </section>
  );
}

const when = (iso: string) => new Intl.DateTimeFormat('en-ZA', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Johannesburg' }).format(new Date(iso));

/**
 * A guest's profile: who they are, what they like, the occasions worth
 * marking, their stays, and the two kinds of personal information that need
 * care: their identity document (encrypted, shown as four digits) and special
 * personal information (encrypted, and only with their recorded consent).
 */
export default function GuestPage() {
  const { id } = useParams<{ id: string }>();
  const [g, setG] = useState<Guest | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<'details' | 'special' | 'identity' | 'occasion' | 'marketing' | null>(null);
  const [revealed, setRevealed] = useState<Identity | null>(null);
  const [canReveal, setCanReveal] = useState(false);

  const load = useCallback(() => guests.get(id).then(setG).catch((e) => setErr(e.message)), [id]);
  useEffect(() => { setCanReveal(canRevealIdentity()); load(); }, [load]);
  // A revealed number does not linger on a front-desk screen.
  useEffect(() => {
    if (!revealed) return;
    const t = setTimeout(() => setRevealed(null), 30_000);
    return () => clearTimeout(t);
  }, [revealed]);

  const run = async (f: () => Promise<Guest>, close = true) => {
    setBusy(true); setErr('');
    try { setG(await f()); if (close) setEditing(null); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  if (!g) return <div className="max-w-6xl">{err ? <Notice>{err}</Notice> : <p className="text-sm text-muted">Loading…</p>}</div>;

  return (
    <div className="max-w-6xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link href="/guests" className="text-[13px] uppercase tracking-[0.16em] text-muted hover:text-ink">← Guests</Link>
        <Link href={`/inbox?guest=${g.id}`} className="text-[13px] uppercase tracking-[0.16em] text-muted underline-offset-4 hover:text-ink hover:underline">Message</Link>
      </div>
      <div className="mt-4 flex flex-wrap items-end justify-between gap-6">
        <div>
          <p className="text-xs uppercase tracking-[0.2em] text-muted">{g.company ?? (g.country ? `Guest · ${g.country}` : 'Guest')}</p>
          <h1 className="mt-3 font-display text-5xl font-light leading-tight">
            {g.name}
            {g.preferredName && g.preferredName !== g.name && <span className="text-muted"> · <em>{g.preferredName}</em></span>}
          </h1>
          {g.vip && (
            <p className="mt-3 flex flex-wrap items-center gap-3 text-[15px]">
              <span className="border border-brass px-3 py-1 text-[11px] uppercase tracking-[0.16em]">VIP</span>
              {g.vipNote && <span className="text-muted">{g.vipNote}</span>}
            </p>
          )}
        </div>
        <dl className="flex gap-10">
          {[
            ['Stays', String(g.stats.stays)],
            ['Nights', String(g.stats.nights)],
            ['Spent', rand(g.stats.spentCents)],
          ].map(([k, v]) => (
            <div key={k}><dt className="text-[11px] uppercase tracking-[0.16em] text-muted">{k}</dt><dd className="mt-1 font-display text-3xl font-light">{v}</dd></div>
          ))}
        </dl>
      </div>

      {err && <div className="mt-6"><Notice>{err}</Notice></div>}

      {g.erasedAt ? (
        <div className="mt-8"><Notice tone="info">
          Personal information erased on {when(g.erasedAt)}{g.erasedReason ? ` (${g.erasedReason})` : ''}. The stays and their
          accounts remain, without a name; invoices already issued are kept as the law requires. If this guest returns, add them as a new guest.
        </Notice></div>
      ) : (
      <div className="mt-8 grid gap-6 lg:grid-cols-2">
        <Section title="Details" action={editing !== 'details' && <Button variant="quiet" onClick={() => setEditing('details')}>Edit</Button>}>
          {editing === 'details' ? (
            <DetailsForm g={g} busy={busy} onCancel={() => setEditing(null)} onSave={(b) => run(() => guests.update(g.id, b))} />
          ) : (
            <dl className="grid grid-cols-2 gap-x-6 gap-y-4 text-sm">
              <div className="col-span-2"><Label>Contact</Label><dd className="mt-1 break-words">{[g.email, g.phone].filter(Boolean).join(' · ') || '—'}</dd></div>
              <div><Label>Language</Label><dd className="mt-1">{g.language ?? '—'}</dd></div>
              <div><Label>Marketing</Label><dd className="mt-1">{g.marketingConsent ? `Opted in ${shortDate(g.marketingConsentAt!.slice(0, 10))}` : 'Not opted in'}</dd></div>
              <div className="col-span-2"><Label>Preferences</Label>
                {g.preferences.length ? <ul className="mt-1 list-inside list-disc">{g.preferences.map((p) => <li key={p}>{p}</li>)}</ul> : <dd className="mt-1 text-muted">None noted yet.</dd>}
              </div>
              {g.tags.length > 0 && <div className="col-span-2"><Label>Tags</Label><dd className="mt-2 flex flex-wrap gap-2">{g.tags.map((t) => <span key={t} className="bg-bg px-2 py-1 text-[11px] uppercase tracking-[0.14em] text-muted">{t}</span>)}</dd></div>}
              {g.notes && <div className="col-span-2"><Label>Notes</Label><dd className="mt-1 whitespace-pre-line">{g.notes}</dd></div>}
            </dl>
          )}
          {editing !== 'details' && (
            <div className="mt-6 border-t border-line pt-5">
              {editing === 'marketing' ? (
                <ConsentForm
                  intro={`Read this to ${callName(g)}, or confirm they ticked it:`}
                  wording={MARKETING_WORDING}
                  busy={busy}
                  submit="Record opt-in"
                  onCancel={() => setEditing(null)}
                  onSave={(c) => run(() => guests.marketing(g.id, { consent: true, ...c }))}
                />
              ) : g.marketingConsent ? (
                <Button variant="quiet" disabled={busy} onClick={() => run(() => guests.marketing(g.id, { consent: false }))}>Opt out of marketing</Button>
              ) : (
                <Button variant="quiet" onClick={() => setEditing('marketing')}>Record marketing opt-in</Button>
              )}
            </div>
          )}
        </Section>

        <Section title="Occasions" action={editing !== 'occasion' && <Button variant="quiet" onClick={() => setEditing('occasion')}>Add</Button>}>
          {g.occasions.length === 0 && editing !== 'occasion' && <p className="text-[15px] text-muted">Birthdays and anniversaries show on Today when they fall during a stay.</p>}
          <ul className="divide-y divide-line">
            {g.occasions.map((o) => (
              <li key={o.id} className="flex items-center justify-between gap-4 py-3">
                <div>
                  <p className="font-display text-xl font-light">{occasionLabel(o.kind)} · {o.day} {MONTH_NAMES[o.month - 1]}{o.year ? ` ${o.year}` : ''}</p>
                  {o.note && <p className="text-sm text-muted">{o.note}</p>}
                </div>
                <button type="button" className="text-[12px] uppercase tracking-[0.16em] text-muted hover:text-danger" disabled={busy}
                  onClick={() => run(() => guests.removeOccasion(g.id, o.id), false)}>Remove</button>
              </li>
            ))}
          </ul>
          {editing === 'occasion' && <OccasionForm busy={busy} onCancel={() => setEditing(null)} onSave={(b) => run(() => guests.addOccasion(g.id, b))} />}
        </Section>

        <Section
          title="Care notes"
          action={g.specialConsentAt && editing !== 'special' && <Button variant="quiet" onClick={() => setEditing('special')}>Edit</Button>}
        >
          {editing === 'special' ? (
            <SpecialForm g={g} busy={busy} onCancel={() => setEditing(null)}
              onSave={(b) => run(() => guests.setSpecial(g.id, b))} />
          ) : g.specialConsentAt ? (
            <>
              {g.special ? (
                <dl className="space-y-4 text-sm">
                  {SPECIAL_FIELDS.filter((f) => g.special?.[f.key]).map((f) => (
                    <div key={f.key}><Label>{f.label}</Label><dd className="mt-1 whitespace-pre-line text-[15px]">{g.special![f.key]}</dd></div>
                  ))}
                </dl>
              ) : <p className="text-[15px] text-muted">Consent on file; nothing noted yet.</p>}
              <p className="mt-5 text-xs text-muted">Consent recorded {when(g.specialConsentAt)}. Encrypted; only staff at the desk can read it.</p>
              <button type="button" disabled={busy} className="mt-3 text-[12px] uppercase tracking-[0.16em] text-muted hover:text-danger"
                onClick={() => { if (window.confirm(`Withdraw ${callName(g)}'s consent? Their care notes are deleted.`)) run(() => guests.withdrawSpecial(g.id, 'Withdrawn at the desk')); }}>
                Withdraw consent and delete notes
              </button>
            </>
          ) : (
            <>
              <p className="text-[15px] leading-relaxed text-muted">
                Allergies, medical diets, health and accessibility notes are special personal information. Ask {callName(g)} first; the
                notes can only be saved with their consent recorded.
              </p>
              <div className="mt-5"><Button onClick={() => setEditing('special')}>Ask and add care notes</Button></div>
            </>
          )}
        </Section>

        <Section title="Identity document">
          {editing === 'identity' ? (
            <IdentityForm busy={busy} onCancel={() => setEditing(null)} onSave={(b) => run(() => guests.setIdentity(g.id, b))} />
          ) : g.identityKind ? (
            <>
              <p className="text-sm text-muted">{idKindLabel(g.identityKind)}</p>
              <p className="mt-1 font-display text-3xl font-light tracking-wide">
                {revealed ? revealed.number : `•••• ${g.identityLast4}`}
              </p>
              {revealed && <p className="mt-1 text-xs text-muted">{[revealed.country, revealed.expires && `expires ${shortDate(revealed.expires)}`].filter(Boolean).join(' · ')} · hides in 30 seconds</p>}
              <div className="mt-5 flex flex-wrap gap-3">
                {canReveal && !revealed && (
                  <Button variant="quiet" disabled={busy} onClick={async () => { try { setRevealed(await guests.revealIdentity(g.id)); } catch (e: any) { setErr(e.message); } }}>Show full number</Button>
                )}
                <Button variant="quiet" onClick={() => setEditing('identity')}>Replace</Button>
                <Button variant="quiet" disabled={busy} onClick={() => { if (window.confirm('Remove the identity document from this profile?')) run(() => guests.clearIdentity(g.id)); }}>Remove</Button>
              </div>
            </>
          ) : (
            <>
              <p className="text-[15px] text-muted">Captured at check-in when the house needs it. Stored encrypted; shown as the last four digits.</p>
              <div className="mt-5"><Button variant="quiet" onClick={() => setEditing('identity')}>Add document</Button></div>
            </>
          )}
        </Section>
      </div>
      )}

      <section className="mt-6">
        <h2 className="font-display text-3xl font-light">Stays</h2>
        {g.stays.length === 0 ? <p className="mt-3 text-[15px] text-muted">No bookings yet.</p> : (
          <div className="card mt-4 overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead className="border-b border-line text-[11px] uppercase tracking-[0.16em] text-muted">
                <tr><th className="px-5 py-3 font-normal">Dates</th><th className="px-5 py-3 font-normal">Room</th><th className="px-5 py-3 font-normal">Status</th><th className="px-5 py-3 text-right font-normal">Total</th></tr>
              </thead>
              <tbody className="divide-y divide-line">
                {g.stays.map((s) => (
                  <tr key={s.id}>
                    <td className="px-5 py-3"><span className="font-display text-lg font-light">{shortDate(s.checkIn)}</span> <span className="text-muted">· {s.nights} night{s.nights === 1 ? '' : 's'}</span><div className="text-xs text-muted">{s.reference}</div></td>
                    <td className="px-5 py-3">{s.roomName}<div className="text-xs text-muted">{s.propertyName}</div></td>
                    <td className="px-5 py-3"><span className={`px-2 py-1 text-[11px] uppercase tracking-[0.14em] ${STATUS_BAR[s.status]}`}>{STATUS_LABELS[s.status]}</span></td>
                    <td className="px-5 py-3 text-right">{rand(s.totalCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {g.consents.length > 0 && (
        <section className="mt-8">
          <h2 className="font-display text-2xl font-light">Consent record</h2>
          <ul className="mt-3 space-y-2 text-sm text-muted">
            {g.consents.map((c, i) => (
              <li key={i}>
                {when(c.at)} · {c.purpose === 'marketing' ? 'Marketing' : 'Care notes'} {c.granted ? 'given' : 'withdrawn'}
                {c.method && ` (${CONSENT_METHODS.find((m) => m.value === c.method)?.label.toLowerCase()})`}
                {c.actor && `, recorded by ${c.actor}`}
                {c.wording && <span className="block pl-4 italic">“{c.wording}”</span>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {!g.erasedAt && canReveal && <Privacy g={g} onErased={load} />}
    </div>
  );
}

/**
 * Retention and erasure, for owners and managers. Erasure is final, so it
 * asks for the reason in words (kept on the profile) and a second, deliberate
 * step; the API refuses while a stay is live or a folio is open, and says so.
 */
function Privacy({ g, onErased }: { g: Guest; onErased: () => void }) {
  const [policy, setPolicy] = useState<RetentionPolicy | null>(null);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => { guests.retentionPolicy().then(setPolicy).catch(() => setPolicy(null)); }, []);

  const erase = async () => {
    setBusy(true); setErr('');
    try { await guests.erase(g.id, reason.trim()); onErased(); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  return (
    <section className="card mt-8 p-8">
      <h2 className="font-display text-2xl font-light">Privacy</h2>
      {policy && (
        <p className="mt-3 max-w-3xl text-[15px] text-muted">
          Kept only as long as needed: care notes go {retentionSpan(policy.careNotesDays)} after a guest&rsquo;s last stay and
          their identity document {retentionSpan(policy.identityDays)} after it. The whole profile is erased after{' '}
          {retentionSpan(policy.guestDays)} without a stay or a message ({retentionSpan(policy.enquiryDays)} for someone who only enquired).
        </p>
      )}
      {!open ? (
        <div className="mt-5"><Button variant="quiet" onClick={() => setOpen(true)}>Erase personal information…</Button></div>
      ) : (
        <div className="mt-5 max-w-2xl space-y-4">
          <p className="text-[15px]">
            This removes {callName(g)}&rsquo;s name, contact details, preferences, occasions, care notes and identity document,
            and the words of their messages. Their stays stay in the books without a name. It cannot be undone.
          </p>
          <Field label="Why" htmlFor="erase-reason" hint="Who asked, how and when: “Guest asked by email on 3 March.”">
            <textarea id="erase-reason" className="input min-h-[80px] w-full" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
          </Field>
          <label className="flex items-start gap-3 text-[15px]">
            <input type="checkbox" className="mt-1" checked={sure} onChange={(e) => setSure(e.target.checked)} />
            I understand this cannot be undone.
          </label>
          {err && <Notice>{err}</Notice>}
          <div className="flex flex-wrap gap-3">
            <Button onClick={erase} disabled={busy || !sure || reason.trim().length < 3}>{busy ? 'Erasing…' : 'Erase'}</Button>
            <Button variant="quiet" onClick={() => { setOpen(false); setSure(false); setErr(''); }}>Cancel</Button>
          </div>
        </div>
      )}
    </section>
  );
}

const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);

function DetailsForm({ g, busy, onSave, onCancel }: { g: Guest; busy: boolean; onSave: (b: any) => void; onCancel: () => void }) {
  const [f, setF] = useState({
    name: g.name, preferredName: g.preferredName ?? '', email: g.email ?? '', phone: g.phone ?? '', country: g.country ?? '',
    language: g.language ?? '', company: g.company ?? '', vip: g.vip, vipNote: g.vipNote ?? '', tags: g.tags.join(', '),
    preferences: g.preferences.join('\n'), notes: g.notes ?? '',
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <form className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => {
      e.preventDefault();
      onSave({
        name: f.name.trim(), preferredName: f.preferredName.trim() || null, email: f.email.trim() || null, phone: f.phone.trim() || null,
        country: f.country.trim() || null, language: f.language.trim() || null, company: f.company.trim() || null, vip: f.vip,
        vipNote: f.vipNote.trim() || null, tags: f.tags.split(',').map((t) => t.trim()).filter(Boolean), preferences: lines(f.preferences),
        notes: f.notes.trim() || null,
      });
    }}>
      <Field label="Name" htmlFor="g-name"><input id="g-name" className="input" value={f.name} onChange={set('name')} required maxLength={120} /></Field>
      <Field label="Likes to be called" htmlFor="g-pref"><input id="g-pref" className="input" value={f.preferredName} onChange={set('preferredName')} maxLength={60} /></Field>
      <Field label="Email" htmlFor="g-email"><input id="g-email" type="email" className="input" value={f.email} onChange={set('email')} /></Field>
      <Field label="Phone" htmlFor="g-phone"><input id="g-phone" type="tel" className="input" value={f.phone} onChange={set('phone')} /></Field>
      <Field label="Country" htmlFor="g-country" hint="Two letters: ZA, GB, DE…"><input id="g-country" className="input" value={f.country} onChange={set('country')} maxLength={2} /></Field>
      <Field label="Language" htmlFor="g-lang" hint="en, af, zu, de…"><input id="g-lang" className="input" value={f.language} onChange={set('language')} maxLength={8} /></Field>
      <div className="sm:col-span-2"><Field label="Company" htmlFor="g-co"><input id="g-co" className="input" value={f.company} onChange={set('company')} maxLength={120} /></Field></div>
      <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={f.vip} onChange={(e) => setF({ ...f, vip: e.target.checked })} /> VIP</label>
      {f.vip && <div className="sm:col-span-2"><Field label="Why VIP" htmlFor="g-vip"><input id="g-vip" className="input" value={f.vipNote} onChange={set('vipNote')} maxLength={500} /></Field></div>}
      <div className="sm:col-span-2"><Field label="Preferences" htmlFor="g-prefs" hint="One per line. Ordinary likes only; allergies and health go in care notes."><textarea id="g-prefs" rows={4} className="input" value={f.preferences} onChange={set('preferences')} /></Field></div>
      <div className="sm:col-span-2"><Field label="Tags" htmlFor="g-tags" hint="Separated by commas."><input id="g-tags" className="input" value={f.tags} onChange={set('tags')} /></Field></div>
      <div className="sm:col-span-2"><Field label="Notes" htmlFor="g-notes"><textarea id="g-notes" rows={3} className="input" value={f.notes} onChange={set('notes')} maxLength={4000} /></Field></div>
      <div className="flex gap-3 sm:col-span-2">
        <Button type="submit" loading={busy} disabled={!f.name.trim()}>Save</Button>
        <Button type="button" variant="quiet" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

function ConsentForm({ intro, wording: initial, submit, busy, onSave, onCancel }: {
  intro: string; wording: string; submit: string; busy: boolean; onSave: (c: { method: ConsentMethod; wording: string }) => void; onCancel: () => void;
}) {
  const [method, setMethod] = useState<ConsentMethod>('verbal');
  const [wording, setWording] = useState(initial);
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); onSave({ method, wording: wording.trim() }); }}>
      <p className="text-sm text-muted">{intro}</p>
      <textarea aria-label="What the guest agreed to" rows={3} className="input" value={wording} onChange={(e) => setWording(e.target.value)} />
      <Field label="How they agreed" htmlFor="c-method">
        <select id="c-method" className="input" value={method} onChange={(e) => setMethod(e.target.value as ConsentMethod)}>
          {CONSENT_METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
        </select>
      </Field>
      <div className="flex gap-3">
        <Button type="submit" loading={busy} disabled={!wording.trim()}>{submit}</Button>
        <Button type="button" variant="quiet" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

function SpecialForm({ g, busy, onSave, onCancel }: { g: Guest; busy: boolean; onSave: (b: any) => void; onCancel: () => void }) {
  const [f, setF] = useState<Record<keyof Special, string>>({
    allergies: g.special?.allergies ?? '', dietary: g.special?.dietary ?? '', health: g.special?.health ?? '', accessibility: g.special?.accessibility ?? '',
  });
  const needsConsent = !g.specialConsentAt;
  const [agreed, setAgreed] = useState(false);
  const [method, setMethod] = useState<ConsentMethod>('verbal');
  const [wording, setWording] = useState(SPECIAL_CONSENT_WORDING);
  return (
    <form className="space-y-4" onSubmit={(e) => {
      e.preventDefault();
      onSave({ ...f, ...(needsConsent ? { consent: { method, wording: wording.trim() } } : {}) });
    }}>
      {needsConsent && (
        <div className="space-y-4 border border-line bg-bg p-5">
          <p className="text-sm">Read this to {callName(g)}, or confirm they agreed in writing:</p>
          <textarea aria-label="What the guest agreed to" rows={4} className="input" value={wording} onChange={(e) => setWording(e.target.value)} />
          <Field label="How they agreed" htmlFor="s-method">
            <select id="s-method" className="input" value={method} onChange={(e) => setMethod(e.target.value as ConsentMethod)}>
              {CONSENT_METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
            </select>
          </Field>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} /> {callName(g)} has agreed to this.</label>
        </div>
      )}
      {SPECIAL_FIELDS.map((s) => (
        <Field key={s.key} label={s.label} htmlFor={`s-${s.key}`} hint={s.hint}>
          <textarea id={`s-${s.key}`} rows={2} className="input" value={f[s.key]} maxLength={2000} disabled={needsConsent && !agreed}
            onChange={(e) => setF({ ...f, [s.key]: e.target.value })} />
        </Field>
      ))}
      <div className="flex gap-3">
        <Button type="submit" loading={busy} disabled={needsConsent && (!agreed || !wording.trim())}>{needsConsent ? 'Record consent and save' : 'Save'}</Button>
        <Button type="button" variant="quiet" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

function IdentityForm({ busy, onSave, onCancel }: { busy: boolean; onSave: (b: { kind: IdKind; number: string; country: string | null; expires: string | null }) => void; onCancel: () => void }) {
  const [kind, setKind] = useState<IdKind>('sa_id');
  const [number, setNumber] = useState('');
  const [country, setCountry] = useState('');
  const [expires, setExpires] = useState('');
  return (
    <form className="grid gap-4 sm:grid-cols-2" autoComplete="off" onSubmit={(e) => {
      e.preventDefault();
      onSave({ kind, number: number.trim(), country: kind === 'sa_id' ? 'ZA' : country.trim() || null, expires: expires || null });
    }}>
      <Field label="Document" htmlFor="i-kind">
        <select id="i-kind" className="input" value={kind} onChange={(e) => setKind(e.target.value as IdKind)}>
          {ID_KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
        </select>
      </Field>
      <Field label="Number" htmlFor="i-number"><input id="i-number" className="input" value={number} onChange={(e) => setNumber(e.target.value)} required maxLength={32} autoComplete="off" /></Field>
      {kind !== 'sa_id' && (
        <>
          <Field label="Issued by" htmlFor="i-country" hint="Two letters: GB, DE…"><input id="i-country" className="input" value={country} onChange={(e) => setCountry(e.target.value)} maxLength={2} /></Field>
          <Field label="Expires" htmlFor="i-exp"><input id="i-exp" type="date" className="input" value={expires} onChange={(e) => setExpires(e.target.value)} /></Field>
        </>
      )}
      <div className="flex gap-3 sm:col-span-2">
        <Button type="submit" loading={busy} disabled={!number.trim()}>Save document</Button>
        <Button type="button" variant="quiet" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

function OccasionForm({ busy, onSave, onCancel }: { busy: boolean; onSave: (b: { kind: OccasionKind; month: number; day: number; year: number | null; note: string | null }) => void; onCancel: () => void }) {
  const [kind, setKind] = useState<OccasionKind>('birthday');
  const [day, setDay] = useState('');
  const [month, setMonth] = useState(1);
  const [year, setYear] = useState('');
  const [note, setNote] = useState('');
  return (
    <form className="mt-4 grid gap-4 border-t border-line pt-5 sm:grid-cols-4" onSubmit={(e) => {
      e.preventDefault();
      onSave({ kind, day: Number(day), month, year: year ? Number(year) : null, note: note.trim() || null });
    }}>
      <div className="sm:col-span-4"><Field label="Occasion" htmlFor="o-kind">
        <select id="o-kind" className="input" value={kind} onChange={(e) => setKind(e.target.value as OccasionKind)}>
          {OCCASION_KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
        </select>
      </Field></div>
      <Field label="Day" htmlFor="o-day"><input id="o-day" inputMode="numeric" className="input" value={day} onChange={(e) => setDay(e.target.value.replace(/\D/g, '').slice(0, 2))} required /></Field>
      <div className="sm:col-span-2"><Field label="Month" htmlFor="o-month">
        <select id="o-month" className="input" value={month} onChange={(e) => setMonth(Number(e.target.value))}>
          {MONTH_NAMES.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
        </select>
      </Field></div>
      <Field label="Year" htmlFor="o-year" hint="Optional"><input id="o-year" inputMode="numeric" className="input" value={year} onChange={(e) => setYear(e.target.value.replace(/\D/g, '').slice(0, 4))} /></Field>
      <div className="sm:col-span-4"><Field label="Note" htmlFor="o-note" hint="A cake, flowers, a bottle of something."><input id="o-note" className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} /></Field></div>
      <div className="flex gap-3 sm:col-span-4">
        <Button type="submit" loading={busy} disabled={!day}>Add occasion</Button>
        <Button type="button" variant="quiet" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
