'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Button, Field, Notice } from '@/components/ui';
import {
  canEditInventory, cityLine, inventory, PROPERTY_TYPES, PropertySummary, PropertyType, propertyTypeLabel,
} from '@/lib/inventory';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Every property the business runs, each a door into its rooms. */
export default function PropertiesPage() {
  const [list, setList] = useState<PropertySummary[] | null>(null);
  const [err, setErr] = useState('');
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [type, setType] = useState<PropertyType>('boutique_hotel');
  const [busy, setBusy] = useState(false);
  const [canEdit, setCanEdit] = useState(false);

  const load = () => inventory.properties().then(setList).catch((e) => setErr(e.message));
  useEffect(() => { setCanEdit(canEditInventory()); load(); }, []);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(''); setBusy(true);
    try {
      const p = await inventory.createProperty({ name: name.trim(), type });
      window.location.href = `/properties/${p.id}`;
    } catch (e: any) { setErr(e.message); setBusy(false); }
  };

  return (
    <div className="max-w-6xl">
      <div className="flex flex-wrap items-end justify-between gap-6">
        <div>
          <p className="text-xs uppercase tracking-[0.2em] text-muted">Inventory</p>
          <h1 className="mt-3 font-display text-5xl font-light leading-tight">Properties</h1>
        </div>
        {canEdit && !adding && <Button onClick={() => setAdding(true)}>Add a property</Button>}
      </div>

      {err && <div className="mt-8"><Notice>{err}</Notice></div>}

      {adding && (
        <form onSubmit={add} className="card mt-8 grid gap-6 p-8 md:grid-cols-[2fr_1fr_auto] md:items-end">
          <Field label="Name" htmlFor="p-name">
            <input id="p-name" className="input" value={name} onChange={(e) => setName(e.target.value)} required autoFocus maxLength={120} />
          </Field>
          <Field label="Kind of property" htmlFor="p-type">
            <select id="p-type" className="input" value={type} onChange={(e) => setType(e.target.value as PropertyType)}>
              {PROPERTY_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
            </select>
          </Field>
          <div className="flex gap-3">
            <Button type="submit" loading={busy} disabled={!name.trim()}>Create</Button>
            <Button type="button" variant="quiet" onClick={() => { setAdding(false); setName(''); }}>Cancel</Button>
          </div>
        </form>
      )}

      {list === null && !err && <p className="mt-10 text-sm text-muted">Loading properties…</p>}

      {list?.length === 0 && (
        <div className="card mt-10 p-10">
          <p className="font-display text-3xl font-light">No properties yet.</p>
          <p className="mt-3 max-w-lg text-[15px] leading-relaxed text-muted">
            {canEdit
              ? 'Add your property, then its room types and rooms. Rates and reservations build on them.'
              : 'An owner or manager adds the property and its rooms.'}
          </p>
        </div>
      )}

      {!!list?.length && (
        <ul className="mt-10 grid gap-6 md:grid-cols-2">
          {list.map((p) => (
            <li key={p.id}>
              <Link href={`/properties/${p.id}`} className="card group block p-8 transition hover:border-ink">
                <p className="text-[11px] uppercase tracking-[0.18em] text-muted">
                  {propertyTypeLabel(p.type)}{cityLine(p.address) ? ` · ${cityLine(p.address)}` : ''}
                  {p.status === 'archived' && ' · Archived'}
                </p>
                <p className="mt-3 font-display text-4xl font-light leading-tight group-hover:italic">{p.name}</p>
                <dl className="mt-6 grid grid-cols-3 gap-4 border-t border-line pt-5 text-sm">
                  <div>
                    <dt className="text-[11px] uppercase tracking-[0.16em] text-muted">Rooms</dt>
                    <dd className="mt-1 font-display text-2xl font-light">
                      {p.activeRoomCount}
                      {p.activeRoomCount !== p.roomCount && <span className="text-base text-muted"> of {p.roomCount}</span>}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] uppercase tracking-[0.16em] text-muted">Room types</dt>
                    <dd className="mt-1 font-display text-2xl font-light">{p.roomTypeCount}</dd>
                  </div>
                  <div>
                    <dt className="text-[11px] uppercase tracking-[0.16em] text-muted">In · Out</dt>
                    <dd className="mt-1 font-display text-2xl font-light">{p.checkInTime} · {p.checkOutTime}</dd>
                  </div>
                </dl>
                {p.roomCount === 0 && <p className="mt-4 text-sm text-muted">{plural(0, 'room')} yet. Open to add them.</p>}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
