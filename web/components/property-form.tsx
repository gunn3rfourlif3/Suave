'use client';
import { useState } from 'react';
import { Button, Field, Notice } from './ui';
import { parseRand, randInput } from '@/lib/rates';
import { Address, Property, PropertyInput, PROPERTY_TYPES, PropertyType } from '@/lib/inventory';

/** The property's own details: what goes on confirmations and the booking site. */
export default function PropertyForm({
  initial, onSave, onCancel,
}: { initial: Property; onSave: (p: PropertyInput) => Promise<void>; onCancel: () => void }) {
  const [p, setP] = useState<Property>(initial);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [hold, setHold] = useState(randInput(initial.damageHoldCents ?? 0));
  const set = (patch: Partial<Property>) => setP({ ...p, ...patch });
  const setAddr = (patch: Partial<Address>) => setP({ ...p, address: { ...p.address, ...patch } });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(''); setBusy(true);
    try {
      await onSave({
        name: p.name.trim(), type: p.type, description: p.description?.trim() || null, address: p.address,
        email: p.email?.trim() || null, phone: p.phone?.trim() || null,
        checkInTime: p.checkInTime, checkOutTime: p.checkOutTime, tourismLevyBps: p.tourismLevyBps ?? 0,
        depositBps: p.depositBps ?? 0, damageHoldCents: hold.trim() === '' || hold.trim() === '0' ? 0 : parseRand(hold) ?? 0,
        legalName: p.legalName?.trim() || null, vatNumber: p.vatNumber?.trim() || null,
        registrationNumber: p.registrationNumber?.trim() || null, invoicePrefix: p.invoicePrefix?.trim().toUpperCase() || null,
      });
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const addr = (key: keyof Address, label: string, id: string) => (
    <Field label={label} htmlFor={id}>
      <input id={id} className="input" value={p.address?.[key] ?? ''} onChange={(e) => setAddr({ [key]: e.target.value })} />
    </Field>
  );

  return (
    <form onSubmit={submit} className="card space-y-8 p-8">
      {err && <Notice>{err}</Notice>}
      <div className="grid gap-6 md:grid-cols-[2fr_1fr]">
        <Field label="Name" htmlFor="pf-name">
          <input id="pf-name" className="input" value={p.name} onChange={(e) => set({ name: e.target.value })} required maxLength={120} />
        </Field>
        <Field label="Kind of property" htmlFor="pf-type">
          <select id="pf-type" className="input" value={p.type} onChange={(e) => set({ type: e.target.value as PropertyType })}>
            {PROPERTY_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
        </Field>
      </div>
      <Field label="Description" htmlFor="pf-desc">
        <textarea id="pf-desc" className="input min-h-[96px]" value={p.description ?? ''} onChange={(e) => set({ description: e.target.value })} />
      </Field>
      <div className="grid gap-6 md:grid-cols-2">
        {addr('line1', 'Street address', 'pf-l1')}
        {addr('suburb', 'Suburb', 'pf-sub')}
        {addr('city', 'City or town', 'pf-city')}
        {addr('province', 'Province', 'pf-prov')}
        {addr('postalCode', 'Postal code', 'pf-pc')}
        {addr('country', 'Country', 'pf-country')}
      </div>
      <div className="grid gap-6 md:grid-cols-4">
        <Field label="Email for guests" htmlFor="pf-email">
          <input id="pf-email" type="email" className="input" value={p.email ?? ''} onChange={(e) => set({ email: e.target.value })} />
        </Field>
        <Field label="Phone" htmlFor="pf-phone" hint="Saved as +27…">
          <input id="pf-phone" type="tel" className="input" value={p.phone ?? ''} onChange={(e) => set({ phone: e.target.value })} />
        </Field>
        <Field label="Check-in from" htmlFor="pf-in">
          <input id="pf-in" type="time" className="input" value={p.checkInTime} onChange={(e) => set({ checkInTime: e.target.value })} required />
        </Field>
        <Field label="Check-out by" htmlFor="pf-out">
          <input id="pf-out" type="time" className="input" value={p.checkOutTime} onChange={(e) => set({ checkOutTime: e.target.value })} required />
        </Field>
      </div>
      <div className="grid gap-6 md:grid-cols-4">
        <Field label="Tourism levy (%)" htmlFor="pf-levy" hint="Added on top of the room rate excluding VAT. TOMSA is 1. 0 for none.">
          <input id="pf-levy" type="number" min={0} max={10} step={0.01} className="input" value={(p.tourismLevyBps ?? 0) / 100}
            onChange={(e) => set({ tourismLevyBps: Math.round((Number(e.target.value) || 0) * 100) })} />
        </Field>
        <Field label="Deposit (% of the stay)" htmlFor="pf-dep" hint="Asked for by card when a booking is made. 0 for none.">
          <input id="pf-dep" type="number" min={0} max={100} step={1} className="input" value={(p.depositBps ?? 0) / 100}
            onChange={(e) => set({ depositBps: Math.min(10_000, Math.max(0, Math.round((Number(e.target.value) || 0) * 100))) })} />
        </Field>
        <Field label="Damage hold (R)" htmlFor="pf-hold" hint="Held on the guest's card, not taken. Released after check-out. 0 for none.">
          <input id="pf-hold" className="input" inputMode="decimal" value={hold} onChange={(e) => setHold(e.target.value)} />
        </Field>
      </div>
      <fieldset className="space-y-4">
        <legend className="text-[11px] font-medium uppercase tracking-[0.18em] text-muted">Invoices</legend>
        <div className="grid gap-6 md:grid-cols-4">
          <Field label="Registered name" htmlFor="pf-legal" hint="As registered, if not the property's name.">
            <input id="pf-legal" className="input" value={p.legalName ?? ''} onChange={(e) => set({ legalName: e.target.value })} maxLength={160} />
          </Field>
          <Field label="VAT number" htmlFor="pf-vat" hint="10 digits, starting with 4. Without one, guests get an invoice, not a tax invoice.">
            <input id="pf-vat" className="input" inputMode="numeric" value={p.vatNumber ?? ''} onChange={(e) => set({ vatNumber: e.target.value })} maxLength={20} />
          </Field>
          <Field label="Company registration" htmlFor="pf-reg">
            <input id="pf-reg" className="input" value={p.registrationNumber ?? ''} onChange={(e) => set({ registrationNumber: e.target.value })} maxLength={40} />
          </Field>
          <Field label="Number prefix" htmlFor="pf-prefix" hint="Starts every invoice number, e.g. KH-INV-00042. Blank: the property's initials.">
            <input id="pf-prefix" className="input uppercase" value={p.invoicePrefix ?? ''} onChange={(e) => set({ invoicePrefix: e.target.value })} maxLength={8} />
          </Field>
        </div>
      </fieldset>
      <div className="flex gap-3">
        <Button type="submit" loading={busy} disabled={!p.name.trim()}>Save details</Button>
        <Button type="button" variant="quiet" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
