'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Field, Notice } from '@/components/ui';
import { claims } from '@/lib/api';
import { inventory, PropertyDetail, PropertySummary } from '@/lib/inventory';
import {
  housekeeping, nextTicketStatuses, REPAIRERS, StaffMember, Ticket, TICKET_PRIORITIES, TICKET_STATUS_LABELS,
  TicketPriority, TicketStatus,
} from '@/lib/housekeeping';

const PRIORITY_LABEL: Record<TicketPriority, string> = { low: 'Low', normal: 'Normal', urgent: 'Urgent' };
const MOVE_LABEL: Partial<Record<TicketStatus, string>> = {
  in_progress: 'Start', waiting: 'Waiting on parts', resolved: 'Resolved', cancelled: 'Cancel', open: 'Reopen',
};
const when = (iso: string) => new Date(iso).toLocaleString('en-ZA', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/**
 * Maintenance tickets: anyone reports a fault; owners, managers and
 * maintenance work it. A ticket can take its room out of order, and
 * resolving it brings the room back as dirty so housekeeping goes in first.
 */
export default function MaintenancePage() {
  const [properties, setProperties] = useState<PropertySummary[] | null>(null);
  const [propertyId, setPropertyId] = useState('');
  const [property, setProperty] = useState<PropertyDetail | null>(null);
  const [tickets, setTickets] = useState<Ticket[] | null>(null);
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [showAll, setShowAll] = useState(false);
  const [err, setErr] = useState('');
  const [note, setNote] = useState<string[]>([]);
  const roles = useMemo(() => claims()?.roles ?? [], []);
  const canFix = roles.some((r) => REPAIRERS.includes(r));

  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [roomId, setRoomId] = useState('');
  const [priority, setPriority] = useState<TicketPriority>('normal');
  const [ooo, setOoo] = useState(false);
  const [until, setUntil] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    inventory.properties().then((ps) => {
      setProperties(ps);
      const first = ps.find((p) => p.status === 'active') ?? ps[0];
      if (first) setPropertyId(first.id);
    }).catch((e) => setErr(e.message));
    housekeeping.staff().then(setStaff).catch(() => {});
  }, []);

  const load = useCallback(async () => {
    if (!propertyId) return;
    try {
      setTickets(await housekeeping.tickets(propertyId, showAll));
      setErr('');
    } catch (e: any) { setErr(e.message); }
  }, [propertyId, showAll]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (propertyId) inventory.property(propertyId).then(setProperty).catch(() => {});
  }, [propertyId]);

  const act = async (f: () => Promise<any>) => {
    setErr(''); setNote([]); setBusy(true);
    try {
      const r = await f();
      if (r?.warnings?.length) setNote(r.warnings);
      await load();
      return true;
    } catch (e: any) { setErr(e.message); return false; } finally { setBusy(false); }
  };

  const report = async (e: React.FormEvent) => {
    e.preventDefault();
    const ok = await act(() => housekeeping.createTicket({
      propertyId, roomId: roomId || null, title: title.trim(), description: description.trim() || undefined, priority,
      outOfOrder: ooo || undefined, outOfOrderUntil: ooo && until ? until : undefined,
    }));
    if (ok) { setAdding(false); setTitle(''); setDescription(''); setRoomId(''); setPriority('normal'); setOoo(false); setUntil(''); }
  };

  const rooms = property?.rooms ?? [];

  return (
    <div className="mx-auto max-w-5xl">
      <div className="flex flex-wrap items-end justify-between gap-6">
        <div>
          <p className="text-xs uppercase tracking-[0.2em] text-muted">Maintenance{property ? ` · ${property.name}` : ''}</p>
          <h1 className="mt-3 font-display text-4xl font-light leading-tight sm:text-5xl">What needs <em>fixing</em></h1>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {properties && properties.length > 1 && (
            <select aria-label="Property" className="input w-56" value={propertyId} onChange={(e) => setPropertyId(e.target.value)}>
              {properties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          )}
          {!adding && <Button onClick={() => setAdding(true)}>Report a fault</Button>}
        </div>
      </div>

      {adding && (
        <form onSubmit={report} className="card mt-8 grid gap-5 p-6 md:grid-cols-2 md:p-8">
          <Field label="What is wrong" htmlFor="t-title"><input id="t-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={160} autoFocus /></Field>
          <Field label="Room" htmlFor="t-room">
            <select id="t-room" className="input" value={roomId} onChange={(e) => { setRoomId(e.target.value); if (!e.target.value) setOoo(false); }}>
              <option value="">Not a room (pool, gate, kitchen…)</option>
              {rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </Field>
          <div className="md:col-span-2">
            <Field label="Details" htmlFor="t-desc"><textarea id="t-desc" className="input min-h-[6rem]" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={4000} /></Field>
          </div>
          <Field label="Priority" htmlFor="t-pri">
            <select id="t-pri" className="input" value={priority} onChange={(e) => setPriority(e.target.value as TicketPriority)}>
              {TICKET_PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}
            </select>
          </Field>
          {canFix && roomId && (
            <div className="space-y-3">
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={ooo} onChange={(e) => setOoo(e.target.checked)} /> Take the room out of order</label>
              {ooo && (
                <label className="block text-[12px] text-muted">Back in service from (optional)
                  <input type="date" className="input mt-1" value={until} onChange={(e) => setUntil(e.target.value)} />
                </label>
              )}
            </div>
          )}
          <div className="flex gap-3 md:col-span-2">
            <Button type="submit" loading={busy} disabled={!title.trim()}>Report</Button>
            <Button type="button" variant="quiet" onClick={() => setAdding(false)}>Cancel</Button>
          </div>
        </form>
      )}

      <label className="mt-8 flex items-center gap-2 text-sm text-muted">
        <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Show resolved and cancelled
      </label>

      {err && <div className="mt-6"><Notice>{err}</Notice></div>}
      {note.length > 0 && <div className="mt-6"><Notice tone="info">{note.map((n) => <p key={n}>{n}</p>)}</Notice></div>}

      {tickets && tickets.length === 0 && (
        <div className="card mt-6 p-8"><p className="font-display text-3xl font-light">Nothing to fix.</p></div>
      )}

      <ul className="mt-6 space-y-4">
        {tickets?.map((k) => (
          <TicketCard key={k.id} ticket={k} canFix={canFix} staff={staff} busy={busy} act={act} />
        ))}
      </ul>
    </div>
  );
}

function TicketCard({ ticket: k, canFix, staff, busy, act }: {
  ticket: Ticket; canFix: boolean; staff: StaffMember[]; busy: boolean; act: (f: () => Promise<any>) => Promise<boolean>;
}) {
  const [resolving, setResolving] = useState(false);
  const [resolution, setResolution] = useState('');
  const closed = k.status === 'resolved' || k.status === 'cancelled';
  const moves = nextTicketStatuses(k.status);

  return (
    <li className={`card p-5 md:p-6 ${k.priority === 'urgent' && !closed ? 'border-l-4 border-l-danger' : ''}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className={`font-display text-2xl font-light ${closed ? 'text-muted' : ''}`}>{k.title}</h2>
          <p className="mt-1 text-[13px] text-muted">
            {[k.roomName ?? 'Not a room', PRIORITY_LABEL[k.priority], k.reportedBy ? `reported by ${k.reportedBy}` : null, when(k.createdAt)].filter(Boolean).join(' · ')}
          </p>
        </div>
        <span className={`shrink-0 px-3 py-1 text-[11px] uppercase tracking-[0.16em] ${closed ? 'border border-line text-muted' : k.status === 'open' ? 'bg-clay text-bone' : 'border border-brand text-ink'}`}>
          {TICKET_STATUS_LABELS[k.status]}
        </span>
      </div>
      {k.description && <p className="mt-3 whitespace-pre-line text-[14px]">{k.description}</p>}
      {k.takesRoomOutOfOrder && !closed && <p className="mt-3 text-[13px] text-danger">{k.roomName} is out of order until this is resolved.</p>}
      {k.resolutionNote && <p className="mt-3 text-[13px] text-muted">Resolution: {k.resolutionNote}</p>}

      {canFix && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {!closed && (
            <select aria-label="Assigned to" className="input w-auto py-2 text-[13px]" value={k.assignedUserId ?? ''} disabled={busy}
              onChange={(e) => act(() => housekeeping.updateTicket(k.id, { assignedUserId: e.target.value || null }))}>
              <option value="">Unassigned</option>
              {staff.map((s) => <option key={s.id} value={s.id}>{s.name ?? s.email}</option>)}
            </select>
          )}
          {moves.filter((m) => m !== 'resolved').map((m) => (
            <Button key={m} variant="quiet" className="px-3 py-2" disabled={busy}
              onClick={() => act(() => housekeeping.updateTicket(k.id, { status: m }))}>{MOVE_LABEL[m]}</Button>
          ))}
          {moves.includes('resolved') && <Button className="px-3 py-2" disabled={busy} onClick={() => setResolving(!resolving)}>Resolved</Button>}
        </div>
      )}
      {!canFix && k.assigneeName && <p className="mt-3 text-[13px] text-muted">With {k.assigneeName}</p>}

      {resolving && (
        <form className="mt-4 flex flex-wrap gap-2 border-t border-line pt-4" onSubmit={async (e) => {
          e.preventDefault();
          if (await act(() => housekeeping.updateTicket(k.id, { status: 'resolved', resolutionNote: resolution.trim() || undefined }))) setResolving(false);
        }}>
          <input aria-label="What was done" className="input min-w-[14rem] flex-1" placeholder="What was done (optional)" value={resolution} onChange={(e) => setResolution(e.target.value)} maxLength={2000} />
          <Button type="submit" disabled={busy}>Mark resolved</Button>
        </form>
      )}
    </li>
  );
}
