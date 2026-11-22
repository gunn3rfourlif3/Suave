'use client';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Notice } from '@/components/ui';
import { claims } from '@/lib/api';
import { inventory, PropertySummary } from '@/lib/inventory';
import { longDate } from '@/lib/grid';
import {
  Board, BoardRoom, BoardTask, CLEANERS, housekeeping, nextRoomStatuses, OCCUPANCY_LABELS, ROOM_STATUS_LABELS,
  RoomEvent, RoomStatus, TASK_KIND_LABELS, TASK_KINDS, TaskKind,
} from '@/lib/housekeeping';

const TASK_ROLES = ['vendor_owner', 'manager', 'front_desk', 'housekeeping'];
type Filter = 'todo' | 'arrivals' | 'ooo' | 'all';
const FILTERS: { value: Filter; label: string }[] = [
  { value: 'todo', label: 'To do' }, { value: 'arrivals', label: 'Arrivals' }, { value: 'ooo', label: 'Out of order' }, { value: 'all', label: 'All rooms' },
];

/** Square swatches, no shadows: Clay for work waiting, the brand colour for clean, Success once signed off. */
const STATUS_LOOK: Record<RoomStatus, string> = {
  dirty: 'bg-clay text-bone',
  clean: 'border border-brand text-ink',
  inspected: 'bg-success text-bone',
  out_of_order: 'bg-danger text-bone',
};
const MOVE_LABEL: Record<RoomStatus, string> = {
  clean: 'Mark clean', inspected: 'Inspected', dirty: 'Mark dirty', out_of_order: 'Out of order',
};

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const party = (a: { adults: number; children: number }) =>
  [plural(a.adults, 'adult'), a.children ? `${a.children} ${a.children === 1 ? 'child' : 'children'}` : ''].filter(Boolean).join(', ');

/**
 * The housekeeping board: one card per room, most urgent first (an arrival
 * whose room is not ready leads). Built for a phone on the trolley: one
 * column, large buttons, nothing that needs a hover. No guest names: the
 * party size and a VIP flag are all housekeeping needs.
 */
export default function HousekeepingPage() {
  const [properties, setProperties] = useState<PropertySummary[] | null>(null);
  const [propertyId, setPropertyId] = useState('');
  const [board, setBoard] = useState<Board | null>(null);
  const [filter, setFilter] = useState<Filter>('todo');
  const [err, setErr] = useState('');
  const [note, setNote] = useState<string[]>([]);
  const roles = useMemo(() => claims()?.roles ?? [], []);

  useEffect(() => {
    inventory.properties().then((ps) => {
      setProperties(ps);
      const first = ps.find((p) => p.status === 'active') ?? ps[0];
      if (first) setPropertyId(first.id);
    }).catch((e) => setErr(e.message));
  }, []);

  const load = useCallback(async () => {
    if (!propertyId) return;
    try { setBoard(await housekeeping.board(propertyId)); setErr(''); } catch (e: any) { setErr(e.message); }
  }, [propertyId]);

  useEffect(() => {
    load();
    // Several people work one board; a minute is fresh enough and cheap.
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [load]);

  /** Every action reloads the board, so what is shown is what the API holds. */
  const act = async (f: () => Promise<any>) => {
    setErr(''); setNote([]);
    try {
      const r = await f();
      if (r?.warnings?.length) setNote(r.warnings);
      await load();
    } catch (e: any) { setErr(e.message); }
  };

  const shown = (board?.rooms ?? []).filter((r) => {
    if (filter === 'all') return true;
    if (filter === 'arrivals') return !!r.arrival;
    if (filter === 'ooo') return r.hkStatus === 'out_of_order';
    return !r.ready || r.tasks.some((t) => t.status === 'open' || t.status === 'in_progress') || (r.occupancy === 'stayover' && r.hkStatus !== 'out_of_order');
  });
  const s = board?.summary;

  return (
    <div className="mx-auto max-w-6xl">
      <div className="flex flex-wrap items-end justify-between gap-6">
        <div>
          <p className="text-xs uppercase tracking-[0.2em] text-muted">Housekeeping{board ? ` · ${board.property.name}` : ''}</p>
          <h1 className="mt-3 font-display text-4xl font-light leading-tight sm:text-5xl">
            {board ? <>The rooms, <em>{longDate(board.date)}</em></> : 'The rooms'}
          </h1>
        </div>
        {properties && properties.length > 1 && (
          <select aria-label="Property" className="input w-56" value={propertyId} onChange={(e) => setPropertyId(e.target.value)}>
            {properties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        )}
      </div>

      {s && (
        <dl className="mt-8 grid grid-cols-2 gap-3 md:grid-cols-4">
          <Tile label="To clean" value={String(s.toClean)} />
          <Tile label="Arrivals ready" value={`${s.arrivalsReady} of ${s.arrivals}`} highlight={s.arrivalsReady < s.arrivals} />
          <Tile label="Out of order" value={String(s.outOfOrder)} />
          <Tile label="Open tasks" value={String(s.openTasks)} />
        </dl>
      )}

      <div className="mt-6 flex flex-wrap gap-2" role="tablist" aria-label="Show">
        {FILTERS.map((f) => (
          <button key={f.value} type="button" role="tab" aria-selected={filter === f.value} onClick={() => setFilter(f.value)}
            className={`border px-4 py-2 text-[12px] uppercase tracking-[0.16em] ${filter === f.value ? 'border-brand bg-brand text-onbrand' : 'border-line bg-card text-ink'}`}>
            {f.label}
          </button>
        ))}
      </div>

      {err && <div className="mt-6"><Notice>{err}</Notice></div>}
      {note.length > 0 && <div className="mt-6"><Notice tone="info">{note.map((n) => <p key={n}>{n}</p>)}</Notice></div>}

      {board && shown.length === 0 && (
        <div className="card mt-6 p-8">
          <p className="font-display text-3xl font-light">{filter === 'todo' ? 'Every room is ready.' : 'Nothing here.'}</p>
        </div>
      )}

      <ul className="mt-6 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {shown.map((r) => (
          <RoomCard key={r.roomId} room={r} roles={roles} today={board!.today} act={act} />
        ))}
      </ul>

      {board && board.unassignedTickets.length > 0 && (
        <p className="mt-8 text-sm text-muted">
          {plural(board.unassignedTickets.length, 'open fault')} not tied to a room. <Link href="/maintenance" className="underline">Maintenance</Link>
        </p>
      )}
    </div>
  );
}

function Tile({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div className={`card p-4 ${highlight ? 'border-brass' : ''}`}>
      <dt className="text-[11px] uppercase tracking-[0.18em] text-muted">{label}</dt>
      <dd className="mt-2 font-display text-3xl font-light">{value}</dd>
    </div>
  );
}

function RoomCard({ room: r, roles, today, act }: {
  room: BoardRoom; roles: string[]; today: string; act: (f: () => Promise<any>) => Promise<void>;
}) {
  const [mode, setMode] = useState<'' | 'ooo' | 'task' | 'history'>('');
  const [reason, setReason] = useState('');
  const [until, setUntil] = useState('');
  const [kind, setKind] = useState<TaskKind>('turndown');
  const [taskNote, setTaskNote] = useState('');
  const [history, setHistory] = useState<RoomEvent[] | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (f: () => Promise<any>) => { setBusy(true); await act(f); setBusy(false); };
  const moves = nextRoomStatuses(r.hkStatus, roles);
  const canTask = roles.some((x) => TASK_ROLES.includes(x));
  const canClean = roles.some((x) => CLEANERS.includes(x));
  const servicedToday = r.tasks.some((t) => t.kind === 'stayover' && t.dueDate === today && t.status === 'done');
  const urgent = r.rank === 0;

  const toggle = (m: typeof mode) => {
    setMode(mode === m ? '' : m);
    if (m === 'history' && mode !== 'history') housekeeping.history(r.roomId).then(setHistory).catch(() => setHistory([]));
  };

  return (
    <li className={`card flex flex-col p-5 ${urgent ? 'border-l-4 border-l-danger' : ''}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-display text-3xl font-light leading-none">{r.name}</h2>
          <p className="mt-2 text-[13px] text-muted">{[r.roomTypeName, r.floor].filter(Boolean).join(' · ')}{!r.active ? ' · off sale' : ''}</p>
        </div>
        <span className={`shrink-0 px-3 py-1 text-[11px] uppercase tracking-[0.16em] ${STATUS_LOOK[r.hkStatus]}`}>{ROOM_STATUS_LABELS[r.hkStatus]}</span>
      </div>

      <p className={`mt-4 text-[15px] ${urgent ? 'text-danger' : 'text-ink'}`}>{r.headline}</p>
      <p className="mt-1 text-[13px] text-muted">
        {OCCUPANCY_LABELS[r.occupancy]}
        {r.arrival && <> · {party(r.arrival)} · {plural(r.arrival.nights, 'night')}</>}
        {r.arrival?.vip && <span className="ml-2 border border-brass px-2 py-[1px] text-[10px] uppercase tracking-[0.16em] text-ink">VIP</span>}
      </p>
      {r.hkStatus === 'out_of_order' && r.outOfOrderReason && (
        <p className="mt-2 text-[13px] text-ink">{r.outOfOrderReason}{r.outOfOrderUntil ? ` · back ${longDate(r.outOfOrderUntil)}` : ' · until further notice'}</p>
      )}

      {r.tasks.length > 0 && (
        <ul className="mt-4 divide-y divide-line border-t border-line">
          {r.tasks.map((t) => <TaskLine key={t.id} task={t} canAct={canTask} busy={busy} run={run} />)}
        </ul>
      )}
      {r.tickets.length > 0 && (
        <ul className="mt-3 space-y-1 text-[13px]">
          {r.tickets.map((k) => (
            <li key={k.id}><Link href="/maintenance" className="text-ink underline decoration-line underline-offset-4">{k.priority === 'urgent' ? 'Urgent: ' : ''}{k.title}</Link></li>
          ))}
        </ul>
      )}

      <div className="mt-auto flex flex-wrap gap-2 pt-5">
        {r.occupancy === 'stayover' && canClean && !servicedToday && r.hkStatus !== 'out_of_order' && (
          <Button disabled={busy} onClick={() => run(() => housekeeping.serviced(r.roomId))}>Serviced</Button>
        )}
        {moves.filter((m) => m !== 'out_of_order').map((m) => (
          <Button key={m} variant={m === 'clean' || m === 'inspected' ? 'primary' : 'quiet'} disabled={busy}
            onClick={() => run(() => housekeeping.setStatus(r.roomId, m))}>
            {r.hkStatus === 'out_of_order' ? 'Back in service' : MOVE_LABEL[m]}
          </Button>
        ))}
        {moves.includes('out_of_order') && <Button variant="quiet" disabled={busy} onClick={() => toggle('ooo')}>Out of order</Button>}
        {canTask && <Button variant="quiet" disabled={busy} onClick={() => toggle('task')}>Add task</Button>}
        <Button variant="quiet" onClick={() => toggle('history')}>History</Button>
      </div>

      {mode === 'ooo' && (
        <form className="mt-4 space-y-3 border-t border-line pt-4" onSubmit={(e) => {
          e.preventDefault();
          run(() => housekeeping.setStatus(r.roomId, 'out_of_order', reason.trim(), until || null)).then(() => { setMode(''); setReason(''); setUntil(''); });
        }}>
          <input aria-label="Why is it out of order" className="input" placeholder="Why, for the team" value={reason} onChange={(e) => setReason(e.target.value)} required maxLength={500} />
          <label className="block text-[12px] text-muted">Back in service from (optional)
            <input type="date" className="input mt-1" min={today} value={until} onChange={(e) => setUntil(e.target.value)} />
          </label>
          <Button type="submit" disabled={busy || !reason.trim()}>Take out of order</Button>
          <p className="text-[12px] text-muted">For a fault someone has to fix, report it on <Link href="/maintenance" className="underline">Maintenance</Link> instead: resolving the ticket brings the room back.</p>
        </form>
      )}

      {mode === 'task' && (
        <form className="mt-4 space-y-3 border-t border-line pt-4" onSubmit={(e) => {
          e.preventDefault();
          run(() => housekeeping.createTask({ roomId: r.roomId, kind, note: taskNote.trim() || undefined })).then(() => { setMode(''); setTaskNote(''); });
        }}>
          <select aria-label="Task" className="input" value={kind} onChange={(e) => setKind(e.target.value as TaskKind)}>
            {TASK_KINDS.filter((k) => k !== 'stayover').map((k) => <option key={k} value={k}>{TASK_KIND_LABELS[k]}</option>)}
          </select>
          <input aria-label="Note" className="input" placeholder={kind === 'other' ? 'What needs doing' : 'Note (optional)'} value={taskNote} onChange={(e) => setTaskNote(e.target.value)} maxLength={1000} required={kind === 'other'} />
          <Button type="submit" disabled={busy}>Add task</Button>
        </form>
      )}

      {mode === 'history' && (
        <ul className="mt-4 space-y-2 border-t border-line pt-4 text-[13px]">
          {history === null && <li className="text-muted">Loading…</li>}
          {history?.length === 0 && <li className="text-muted">No changes recorded yet.</li>}
          {history?.slice(0, 8).map((h) => (
            <li key={h.id}>
              <span className="text-ink">{h.from ? `${ROOM_STATUS_LABELS[h.from]} → ` : ''}{ROOM_STATUS_LABELS[h.to]}</span>
              <span className="text-muted"> · {new Date(h.at).toLocaleString('en-ZA', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}{h.actor ? ` · ${h.actor}` : ''}{h.reason ? ` · ${h.reason}` : ''}</span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function TaskLine({ task: t, canAct, busy, run }: { task: BoardTask; canAct: boolean; busy: boolean; run: (f: () => Promise<any>) => Promise<void> }) {
  const finished = t.status === 'done';
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-3">
      <div className="min-w-0 text-[14px]">
        <span className={finished ? 'text-muted line-through' : 'text-ink'}>{TASK_KIND_LABELS[t.kind]}</span>
        {t.priority === 'high' && !finished && <span className="ml-2 text-[11px] uppercase tracking-[0.16em] text-clay">Priority</span>}
        <span className="block text-[12px] text-muted">
          {[t.status === 'in_progress' ? 'Started' : finished ? 'Done' : null, t.assigneeName, t.note].filter(Boolean).join(' · ') || 'Not started'}
        </span>
      </div>
      {canAct && !finished && (
        <div className="flex gap-2">
          {t.status === 'open' && <Button variant="quiet" className="px-3 py-2" disabled={busy} onClick={() => run(() => housekeeping.updateTask(t.id, { status: 'in_progress' }))}>Start</Button>}
          <Button className="px-3 py-2" disabled={busy} onClick={() => run(() => housekeeping.updateTask(t.id, { status: 'done' }))}>Done</Button>
        </div>
      )}
    </li>
  );
}
