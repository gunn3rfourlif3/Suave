'use client';
import { useState } from 'react';
import { Button, Field, Notice } from './ui';
import { Bed, BED_LABELS, BED_TYPES, BedType, bedsSleep, SUGGESTED_AMENITIES } from '@/lib/beds';
import { RoomType, RoomTypeInput } from '@/lib/inventory';

const num = (s: string) => (s.trim() === '' ? null : Number(s));

/**
 * Create or edit a room type. The checks here are a courtesy so the person
 * sees the problem as they type; the API applies the same rules and its
 * sentences are shown if anything gets past.
 */
export default function RoomTypeForm({
  propertyId, initial, onSave, onCancel,
}: {
  propertyId: string;
  initial?: RoomType;
  onSave: (input: RoomTypeInput) => Promise<void>;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [code, setCode] = useState(initial?.code ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [maxOccupancy, setMaxOccupancy] = useState(String(initial?.maxOccupancy ?? 2));
  const [maxAdults, setMaxAdults] = useState(initial?.maxAdults != null ? String(initial.maxAdults) : '');
  const [maxChildren, setMaxChildren] = useState(initial?.maxChildren != null ? String(initial.maxChildren) : '');
  const [sizeSqm, setSizeSqm] = useState(initial?.sizeSqm != null ? String(initial.sizeSqm) : '');
  const [beds, setBeds] = useState<Bed[]>(initial?.bedConfiguration?.length ? initial.bedConfiguration : [{ type: 'queen', count: 1 }]);
  const [amenities, setAmenities] = useState<string[]>(initial?.amenities ?? []);
  const [amenityDraft, setAmenityDraft] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const sleeps = bedsSleep(beds);
  const adultsCap = num(maxAdults) ?? num(maxOccupancy) ?? 0;
  const bedWarning = beds.length === 0
    ? 'Add at least one bed.'
    : sleeps < adultsCap ? `These beds sleep ${sleeps}, fewer than the ${adultsCap} adults this room would be sold for.` : '';

  const addAmenity = (raw: string) => {
    const a = raw.replace(/\s+/g, ' ').trim();
    if (!a || amenities.some((x) => x.toLowerCase() === a.toLowerCase())) return;
    setAmenities([...amenities, a]);
  };
  const setBed = (i: number, patch: Partial<Bed>) => setBeds(beds.map((b, j) => (j === i ? { ...b, ...patch } : b)));
  const unusedBed = BED_TYPES.find((t) => !beds.some((b) => b.type === t)) ?? 'single';

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(''); setBusy(true);
    try {
      await onSave({
        ...(initial ? {} : { propertyId }),
        name: name.trim(),
        code: code.trim() || null,
        description: description.trim() || null,
        maxOccupancy: Number(maxOccupancy),
        maxAdults: num(maxAdults),
        maxChildren: num(maxChildren),
        sizeSqm: num(sizeSqm),
        bedConfiguration: beds,
        amenities: amenityDraft.trim() ? [...amenities, amenityDraft.trim()] : amenities,
      });
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  return (
    <form onSubmit={submit} className="card space-y-8 p-8">
      <p className="font-display text-3xl font-light">{initial ? <>Edit <em>{initial.name}</em></> : 'A new room type'}</p>
      {err && <Notice>{err}</Notice>}

      <div className="grid gap-6 md:grid-cols-[2fr_1fr_1fr]">
        <Field label="Name" htmlFor="rt-name" hint="As guests will see it: Garden Room, The Villa.">
          <input id="rt-name" className="input" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} autoFocus />
        </Field>
        <Field label="Short code" htmlFor="rt-code" hint="Up to six letters, for the calendar.">
          <input id="rt-code" className="input uppercase" value={code} onChange={(e) => setCode(e.target.value.replace(/[^A-Za-z0-9]/g, '').slice(0, 6))} />
        </Field>
        <Field label="Size (m²)" htmlFor="rt-size">
          <input id="rt-size" className="input" type="number" min={1} value={sizeSqm} onChange={(e) => setSizeSqm(e.target.value)} />
        </Field>
      </div>

      <Field label="Description" htmlFor="rt-desc">
        <textarea id="rt-desc" className="input min-h-[96px]" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={4000} />
      </Field>

      <div className="grid gap-6 md:grid-cols-3">
        <Field label="Sleeps at most" htmlFor="rt-max">
          <input id="rt-max" className="input" type="number" min={1} max={30} value={maxOccupancy} onChange={(e) => setMaxOccupancy(e.target.value)} required />
        </Field>
        <Field label="Of whom adults, at most" htmlFor="rt-adults" hint="Leave blank if any guest may be an adult.">
          <input id="rt-adults" className="input" type="number" min={1} max={30} value={maxAdults} onChange={(e) => setMaxAdults(e.target.value)} />
        </Field>
        <Field label="Children, at most" htmlFor="rt-children" hint="0 for adults only.">
          <input id="rt-children" className="input" type="number" min={0} max={30} value={maxChildren} onChange={(e) => setMaxChildren(e.target.value)} />
        </Field>
      </div>

      <fieldset className="space-y-3">
        <legend className="text-[11px] font-medium uppercase tracking-[0.18em] text-muted">Beds</legend>
        {beds.map((b, i) => (
          <div key={i} className="flex flex-wrap items-center gap-3">
            <input aria-label="How many" className="input w-24" type="number" min={1} max={20} value={b.count}
              onChange={(e) => setBed(i, { count: Math.max(1, Number(e.target.value) || 1) })} />
            <select aria-label="Bed" className="input w-56" value={b.type} onChange={(e) => setBed(i, { type: e.target.value as BedType })}>
              {BED_TYPES.map((t) => <option key={t} value={t}>{BED_LABELS[t]}</option>)}
            </select>
            <button type="button" className="text-xs uppercase tracking-[0.16em] text-muted hover:text-ink" onClick={() => setBeds(beds.filter((_, j) => j !== i))}>
              Remove
            </button>
          </div>
        ))}
        <div className="flex flex-wrap items-center gap-6">
          <button type="button" className="text-xs uppercase tracking-[0.16em] text-ink underline-offset-4 hover:underline"
            onClick={() => setBeds([...beds, { type: unusedBed, count: 1 }])}>
            Add a bed
          </button>
          <span className="text-sm text-muted">Sleeps {sleeps}{beds.some((b) => b.type === 'cot') ? ', plus a cot' : ''}.</span>
        </div>
        {bedWarning && <p className="text-sm text-clay">{bedWarning}</p>}
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="text-[11px] font-medium uppercase tracking-[0.18em] text-muted">Amenities</legend>
        {amenities.length > 0 && (
          <ul className="flex flex-wrap gap-2">
            {amenities.map((a) => (
              <li key={a} className="flex items-center gap-2 border border-line bg-bg px-3 py-1 text-sm">
                {a}
                <button type="button" aria-label={`Remove ${a}`} className="text-muted hover:text-ink" onClick={() => setAmenities(amenities.filter((x) => x !== a))}>×</button>
              </li>
            ))}
          </ul>
        )}
        <input className="input" placeholder="Type an amenity and press Enter" value={amenityDraft}
          onChange={(e) => setAmenityDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addAmenity(amenityDraft); setAmenityDraft(''); }
          }} />
        <div className="flex flex-wrap gap-2">
          {SUGGESTED_AMENITIES.filter((s) => !amenities.some((a) => a.toLowerCase() === s.toLowerCase())).map((s) => (
            <button key={s} type="button" onClick={() => addAmenity(s)}
              className="border border-dashed border-line px-3 py-1 text-sm text-muted hover:border-ink hover:text-ink">
              + {s}
            </button>
          ))}
        </div>
      </fieldset>

      <div className="flex gap-3">
        <Button type="submit" loading={busy} disabled={!name.trim() || !!bedWarning}>{initial ? 'Save changes' : 'Add room type'}</Button>
        <Button type="button" variant="quiet" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
