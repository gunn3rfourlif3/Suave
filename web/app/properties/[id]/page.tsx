'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { Button, Field, Notice } from '@/components/ui';
import PropertyForm from '@/components/property-form';
import RoomTypeForm from '@/components/room-type-form';
import BookingSiteSection from '@/components/booking-site-section';
import { bedsSleep, describeBeds } from '@/lib/beds';
import {
  canEditInventory, cityLine, inventory, PropertyDetail, Room, RoomType, propertyTypeLabel,
} from '@/lib/inventory';

// anchor: the card the form opened in, so changing the type does not move the form.
type RoomDraft = { id?: string; anchor: string; name: string; roomTypeId: string; floor: string; notes: string; active: boolean };
const blankRoom = (roomTypeId: string): RoomDraft => ({ anchor: roomTypeId, name: '', roomTypeId, floor: '', notes: '', active: true });

const occupancyLine = (t: RoomType) => {
  const parts = [`Sleeps ${t.maxOccupancy}`];
  if (t.maxAdults != null && t.maxAdults < t.maxOccupancy) parts.push(`${t.maxAdults} adults at most`);
  if (t.maxChildren === 0) parts.push('adults only');
  else if (t.maxChildren != null) parts.push(`${t.maxChildren} ${t.maxChildren === 1 ? 'child' : 'children'} at most`);
  return parts.join(' · ');
};

/**
 * One property: its details, its room types and its rooms, on one page,
 * because an owner sets them up in that order and in one sitting. Changes
 * reload the whole property so counts and room-type names never go stale.
 */
export default function PropertyPage() {
  const { id } = useParams<{ id: string }>();
  const [p, setP] = useState<PropertyDetail | null>(null);
  const [err, setErr] = useState('');
  const [canEdit, setCanEdit] = useState(false);
  const [editingDetails, setEditingDetails] = useState(false);
  const [typeForm, setTypeForm] = useState<RoomType | 'new' | null>(null);
  const [room, setRoom] = useState<RoomDraft | null>(null);
  const [roomErr, setRoomErr] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    () => inventory.property(id).then((d) => { setP(d); setErr(''); }).catch((e) => setErr(e.message)),
    [id],
  );
  useEffect(() => { setCanEdit(canEditInventory()); load(); }, [load]);

  const act = async (fn: () => Promise<unknown>) => {
    setErr('');
    try { await fn(); await load(); } catch (e: any) { setErr(e.message); }
  };

  const saveRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!room) return;
    setRoomErr(''); setBusy(true);
    const body = {
      name: room.name.trim(), roomTypeId: room.roomTypeId, floor: room.floor.trim() || null,
      notes: room.notes.trim() || null, active: room.active,
    };
    try {
      if (room.id) await inventory.updateRoom(room.id, body);
      else await inventory.createRoom(body);
      setRoom(null);
      await load();
    } catch (e: any) { setRoomErr(e.message); } finally { setBusy(false); }
  };

  if (!p) {
    return (
      <div className="max-w-6xl">
        <Link href="/properties" className="text-xs uppercase tracking-[0.18em] text-muted hover:text-ink">← Properties</Link>
        <div className="mt-8">{err ? <Notice>{err}</Notice> : <p className="text-sm text-muted">Loading…</p>}</div>
      </div>
    );
  }

  const roomsOf = (typeId: string) => p.rooms.filter((r) => r.roomTypeId === typeId);
  const activeRooms = p.rooms.filter((r) => r.active).length;
  const address = [p.address?.line1, cityLine(p.address), p.address?.province].filter(Boolean).join(', ');

  return (
    <div className="max-w-6xl">
      <Link href="/properties" className="text-xs uppercase tracking-[0.18em] text-muted hover:text-ink">← Properties</Link>

      <div className="mt-6 flex flex-wrap items-end justify-between gap-6">
        <div>
          <p className="text-xs uppercase tracking-[0.2em] text-muted">
            {propertyTypeLabel(p.type)}{p.status === 'archived' && ' · Archived'}
          </p>
          <h1 className="mt-3 font-display text-5xl font-light leading-tight">{p.name}</h1>
          {address && <p className="mt-2 text-[15px] text-muted">{address}</p>}
        </div>
        {canEdit && !editingDetails && (
          <div className="flex flex-wrap gap-3">
            <Button variant="quiet" onClick={() => setEditingDetails(true)}>Edit details</Button>
            <Button variant="quiet" onClick={() => act(() => inventory.updateProperty(p.id, { status: p.status === 'active' ? 'archived' : 'active' }))}>
              {p.status === 'active' ? 'Archive' : 'Restore'}
            </Button>
          </div>
        )}
      </div>

      {err && <div className="mt-8"><Notice>{err}</Notice></div>}

      {editingDetails ? (
        <div className="mt-8">
          <PropertyForm
            initial={p}
            onCancel={() => setEditingDetails(false)}
            onSave={async (input) => { await inventory.updateProperty(p.id, input); setEditingDetails(false); await load(); }}
          />
        </div>
      ) : (
        <dl className="card mt-8 grid gap-6 p-8 sm:grid-cols-2 lg:grid-cols-4">
          {[
            ['Rooms on sale', `${activeRooms}${activeRooms !== p.rooms.length ? ` of ${p.rooms.length}` : ''}`],
            ['Check-in from', p.checkInTime],
            ['Check-out by', p.checkOutTime],
            ['Guest contact', [p.email, p.phone].filter(Boolean).join(' · ') || '—'],
          ].map(([k, v]) => (
            <div key={k}>
              <dt className="text-[11px] uppercase tracking-[0.16em] text-muted">{k}</dt>
              <dd className="mt-1 break-words font-display text-2xl font-light">{v}</dd>
            </div>
          ))}
          {p.description && <p className="text-[15px] leading-relaxed text-muted sm:col-span-2 lg:col-span-4">{p.description}</p>}
        </dl>
      )}

      <section className="mt-14" aria-labelledby="types-h">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <h2 id="types-h" className="font-display text-4xl font-light">Rooms</h2>
          {canEdit && typeForm === null && <Button onClick={() => setTypeForm('new')}>Add a room type</Button>}
        </div>

        {typeForm !== null && (
          <div className="mt-6">
            <RoomTypeForm
              propertyId={p.id}
              initial={typeForm === 'new' ? undefined : typeForm}
              onCancel={() => setTypeForm(null)}
              onSave={async (input) => {
                if (typeForm === 'new') await inventory.createRoomType(input);
                else await inventory.updateRoomType(typeForm.id, input);
                setTypeForm(null);
                await load();
              }}
            />
          </div>
        )}

        {p.roomTypes.length === 0 && typeForm === null && (
          <div className="card mt-6 p-10">
            <p className="font-display text-3xl font-light">No room types yet.</p>
            <p className="mt-3 max-w-lg text-[15px] leading-relaxed text-muted">
              A room type is what a guest books: its beds, how many it sleeps and what it offers. Add one, then the rooms of that type.
            </p>
          </div>
        )}

        <div className="mt-6 space-y-6">
          {p.roomTypes.map((t) => {
            const rooms = roomsOf(t.id);
            return (
              <article key={t.id} className="card p-8">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <p className="text-[11px] uppercase tracking-[0.18em] text-muted">
                      {t.code ? `${t.code} · ` : ''}{occupancyLine(t)}{t.sizeSqm ? ` · ${t.sizeSqm} m²` : ''}
                    </p>
                    <h3 className="mt-2 font-display text-3xl font-light">{t.name}</h3>
                    <p className="mt-1 text-sm text-muted">
                      {describeBeds(t.bedConfiguration)}{bedsSleep(t.bedConfiguration) ? ` — beds sleep ${bedsSleep(t.bedConfiguration)}` : ''}
                    </p>
                  </div>
                  {canEdit && (
                    <div className="flex flex-wrap gap-4 text-xs uppercase tracking-[0.16em]">
                      <button type="button" className="text-muted hover:text-ink" onClick={() => setTypeForm(t)}>Edit</button>
                      <button type="button" className="text-muted hover:text-ink" onClick={() => { setRoomErr(''); setRoom(blankRoom(t.id)); }}>Add a room</button>
                      {rooms.length === 0 && (
                        <button type="button" className="text-muted hover:text-ink" onClick={() => act(() => inventory.removeRoomType(t.id))}>Remove</button>
                      )}
                    </div>
                  )}
                </div>
                {t.description && <p className="mt-4 max-w-3xl text-[15px] leading-relaxed text-muted">{t.description}</p>}
                {t.amenities.length > 0 && (
                  <ul className="mt-4 flex flex-wrap gap-2">
                    {t.amenities.map((a) => <li key={a} className="border border-line bg-bg px-3 py-1 text-sm">{a}</li>)}
                  </ul>
                )}

                <ul className="mt-6 divide-y divide-line border-t border-line">
                  {rooms.length === 0 && <li className="py-4 text-sm text-muted">No rooms of this type yet.</li>}
                  {rooms.map((r: Room) => (
                    <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-4">
                      <div>
                        <span className="font-display text-xl font-light">{r.name}</span>
                        {r.floor && <span className="ml-3 text-sm text-muted">{r.floor}</span>}
                        {!r.active && <span className="ml-3 border border-line px-2 py-0.5 text-[11px] uppercase tracking-[0.16em] text-clay">Off sale</span>}
                        {r.notes && <p className="mt-1 text-sm text-muted">{r.notes}</p>}
                      </div>
                      {canEdit && (
                        <div className="flex gap-4 text-xs uppercase tracking-[0.16em]">
                          <button type="button" className="text-muted hover:text-ink" onClick={() => {
                            setRoomErr('');
                            setRoom({ id: r.id, anchor: r.roomTypeId, name: r.name, roomTypeId: r.roomTypeId, floor: r.floor ?? '', notes: r.notes ?? '', active: r.active });
                          }}>Edit</button>
                          <button type="button" className="text-muted hover:text-ink" onClick={() => act(() => inventory.updateRoom(r.id, { active: !r.active }))}>
                            {r.active ? 'Take off sale' : 'Put on sale'}
                          </button>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>

                {room && room.anchor === t.id && (
                  <form onSubmit={saveRoom} className="mt-6 space-y-6 border-t border-line pt-6">
                    <p className="font-display text-2xl font-light">{room.id ? <>Edit <em>{room.name || 'room'}</em></> : `A new ${t.name}`}</p>
                    {roomErr && <Notice>{roomErr}</Notice>}
                    <div className="grid gap-6 md:grid-cols-3">
                      <Field label="Room name or number" htmlFor="rm-name">
                        <input id="rm-name" className="input" value={room.name} onChange={(e) => setRoom({ ...room, name: e.target.value })} required maxLength={60} autoFocus />
                      </Field>
                      <Field label="Floor" htmlFor="rm-floor">
                        <input id="rm-floor" className="input" value={room.floor} onChange={(e) => setRoom({ ...room, floor: e.target.value })} maxLength={20} />
                      </Field>
                      <Field label="Room type" htmlFor="rm-type" hint={room.id ? 'Change it after a refit.' : undefined}>
                        <select id="rm-type" className="input" value={room.roomTypeId} onChange={(e) => setRoom({ ...room, roomTypeId: e.target.value })}>
                          {p.roomTypes.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                        </select>
                      </Field>
                    </div>
                    <Field label="Notes for staff" htmlFor="rm-notes">
                      <input id="rm-notes" className="input" value={room.notes} onChange={(e) => setRoom({ ...room, notes: e.target.value })} maxLength={2000} />
                    </Field>
                    <label className="flex items-center gap-3 text-sm">
                      <input type="checkbox" checked={room.active} onChange={(e) => setRoom({ ...room, active: e.target.checked })} />
                      On sale
                    </label>
                    <div className="flex gap-3">
                      <Button type="submit" loading={busy} disabled={!room.name.trim()}>{room.id ? 'Save room' : 'Add room'}</Button>
                      <Button type="button" variant="quiet" onClick={() => setRoom(null)}>Cancel</Button>
                    </div>
                  </form>
                )}
              </article>
            );
          })}
        </div>
      </section>

      <BookingSiteSection propertyId={p.id} />
    </div>
  );
}
