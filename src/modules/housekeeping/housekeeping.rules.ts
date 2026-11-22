/**
 * Housekeeping's rules, pure so test/housekeeping-rules.spec.ts can pin them
 * and web/lib/housekeeping.ts can mirror them (test/web-housekeeping.spec.ts
 * fails if the two drift).
 *
 * A room is dirty, clean, inspected or out of order. Who may move it where is
 * a matter of trust: the person who cleaned a room does not sign it off, and
 * only someone who can fix a room takes it out of service or brings it back.
 */

export const ROOM_STATUSES = ['dirty', 'clean', 'inspected', 'out_of_order'] as const;
export type RoomStatus = (typeof ROOM_STATUSES)[number];

export const ROOM_STATUS_LABELS: Record<RoomStatus, string> = {
  dirty: 'Dirty', clean: 'Clean', inspected: 'Inspected', out_of_order: 'Out of order',
};

/** Clean or inspected: a guest can be shown in. */
export const READY_STATUSES: readonly RoomStatus[] = ['clean', 'inspected'];
export const isReady = (s: RoomStatus) => READY_STATUSES.includes(s);

export const TASK_KINDS = ['departure_clean', 'stayover', 'turndown', 'inspection', 'deep_clean', 'other'] as const;
export type TaskKind = (typeof TASK_KINDS)[number];
export const TASK_KIND_LABELS: Record<TaskKind, string> = {
  departure_clean: 'Departure clean', stayover: 'Stayover service', turndown: 'Turndown',
  inspection: 'Inspection', deep_clean: 'Deep clean', other: 'Other',
};
/** One of each per room per day (uq_tasks_room_kind_day). */
export const DAILY_TASK_KINDS: readonly TaskKind[] = ['departure_clean', 'stayover', 'turndown'];

export const TASK_STATUSES = ['open', 'in_progress', 'done', 'cancelled'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TICKET_STATUSES = ['open', 'in_progress', 'waiting', 'resolved', 'cancelled'] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];
export const TICKET_STATUS_LABELS: Record<TicketStatus, string> = {
  open: 'Open', in_progress: 'In progress', waiting: 'Waiting on parts', resolved: 'Resolved', cancelled: 'Cancelled',
};
export const TICKET_PRIORITIES = ['low', 'normal', 'urgent'] as const;
export type TicketPriority = (typeof TICKET_PRIORITIES)[number];
export const OPEN_TICKET_STATUSES: readonly TicketStatus[] = ['open', 'in_progress', 'waiting'];

const MANAGE = ['vendor_owner', 'manager'];
/** Who may take a room out of service and bring it back. */
export const REPAIRERS = [...MANAGE, 'maintenance'];
/** Who cleans. */
export const CLEANERS = [...MANAGE, 'housekeeping'];
/** Who signs a clean room off: not the housekeeper who cleaned it. */
export const INSPECTORS = MANAGE;
/** Who may say a ready room needs another pass (a guest looked round it, a spill). */
export const SOILERS = [...MANAGE, 'front_desk', 'housekeeping'];

const any = (roles: readonly string[], allowed: readonly string[]) => roles.some((r) => allowed.includes(r));

/**
 * Why a room may not move from one status to another for someone with these
 * roles, or null when it may. Sentences, because the board shows them.
 */
export function roomTransitionProblem(
  from: RoomStatus, to: RoomStatus, roles: readonly string[], opts: { reason?: string | null } = {},
): string | null {
  if (!ROOM_STATUSES.includes(to)) return 'Unknown room status.';
  if (from === to) return `The room is already ${ROOM_STATUS_LABELS[to].toLowerCase()}.`;
  if (to === 'out_of_order') {
    if (!any(roles, REPAIRERS)) return 'Only an owner, manager or maintenance can take a room out of order.';
    if (!opts.reason?.trim()) return 'Say why the room is out of order.';
    return null;
  }
  if (from === 'out_of_order') {
    // A room back from repairs has had tradespeople in it.
    if (to !== 'dirty') return 'A room back from maintenance is cleaned before anyone is shown in: return it as dirty.';
    if (!any(roles, REPAIRERS)) return 'Only an owner, manager or maintenance can put a room back in service.';
    return null;
  }
  if (to === 'clean') {
    if (from === 'inspected') return 'The room is already inspected. Mark it dirty if it needs another pass.';
    if (!any(roles, CLEANERS)) return 'Only housekeeping, a manager or the owner can mark a room clean.';
    return null;
  }
  if (to === 'inspected') {
    if (from !== 'clean') return 'Clean the room before it is inspected.';
    if (!any(roles, INSPECTORS)) return 'Only an owner or manager can sign off an inspection.';
    return null;
  }
  // to === 'dirty'
  if (!any(roles, SOILERS)) return 'Only the front desk, housekeeping, a manager or the owner can mark a room dirty.';
  return null;
}

const TASK_NEXT: Record<TaskStatus, readonly TaskStatus[]> = {
  open: ['in_progress', 'done', 'cancelled'],
  in_progress: ['open', 'done', 'cancelled'],
  done: [],
  cancelled: [],
};

export function taskTransitionProblem(from: TaskStatus, to: TaskStatus): string | null {
  if (!TASK_STATUSES.includes(to)) return 'Unknown task status.';
  if (from === to) return 'Nothing to change.';
  if (from === 'done') return 'This task is done. Add a new one if the room needs more.';
  if (from === 'cancelled') return 'This task was cancelled. Add a new one instead.';
  return TASK_NEXT[from].includes(to) ? null : 'That step is not possible from here.';
}

const TICKET_NEXT: Record<TicketStatus, readonly TicketStatus[]> = {
  open: ['in_progress', 'waiting', 'resolved', 'cancelled'],
  in_progress: ['open', 'waiting', 'resolved', 'cancelled'],
  waiting: ['in_progress', 'resolved', 'cancelled'],
  // A fix that did not hold reopens the same ticket, keeping its story.
  resolved: ['open'],
  cancelled: [],
};

export function ticketTransitionProblem(from: TicketStatus, to: TicketStatus): string | null {
  if (!TICKET_STATUSES.includes(to)) return 'Unknown ticket status.';
  if (from === to) return 'Nothing to change.';
  if (from === 'cancelled') return 'This ticket was cancelled. Report a new one instead.';
  return TICKET_NEXT[from].includes(to) ? null : `A ${TICKET_STATUS_LABELS[from].toLowerCase()} ticket cannot go to ${TICKET_STATUS_LABELS[to].toLowerCase()}.`;
}

export interface OutOfOrderRoom { name: string; hkStatus: RoomStatus; outOfOrderUntil: string | null }

/**
 * Why a stay cannot be sold in this room because it is out of order, or null.
 * `outOfOrderUntil` is the first night back in service (exclusive), so a stay
 * arriving that night or later is fine; no date means until further notice.
 */
export function outOfOrderProblem(room: OutOfOrderRoom, checkIn: string): string | null {
  if (room.hkStatus !== 'out_of_order') return null;
  if (!room.outOfOrderUntil) return `${room.name} is out of order until further notice. Choose another room.`;
  if (checkIn < room.outOfOrderUntil) return `${room.name} is out of order until ${room.outOfOrderUntil}. Choose another room or a later arrival.`;
  return null;
}

// ---- The board ----

export interface BoardRoomIn {
  id: string; name: string; floor: string | null; roomTypeName: string; sortKey: number; active: boolean;
  hkStatus: RoomStatus; hkStatusAt: string; outOfOrderReason: string | null; outOfOrderUntil: string | null;
}
/** A stay touching today. No guest names: housekeeping needs the party, not the person. */
export interface BoardStayIn {
  id: string; roomId: string; status: string; checkIn: string; checkOut: string; adults: number; children: number; vip: boolean;
}
export interface BoardTaskIn {
  id: string; roomId: string; kind: TaskKind; status: TaskStatus; priority: 'normal' | 'high'; dueDate: string;
  assignedUserId: string | null; assigneeName: string | null; note: string | null;
}
export interface BoardTicketIn { id: string; roomId: string | null; title: string; priority: TicketPriority; status: TicketStatus }

export type Occupancy = 'vacant' | 'arriving' | 'departing' | 'departed' | 'turnaround' | 'stayover';

export interface BoardRow {
  roomId: string; name: string; floor: string | null; roomTypeName: string; active: boolean;
  hkStatus: RoomStatus; hkStatusAt: string; outOfOrderReason: string | null; outOfOrderUntil: string | null;
  occupancy: Occupancy;
  /** The guest is still in the room (departing, turnaround before they leave, stayover). */
  occupied: boolean;
  arrival: { reservationId: string; adults: number; children: number; vip: boolean; nights: number } | null;
  ready: boolean;
  /** 0 is the most urgent. */
  rank: number;
  headline: string;
  tasks: BoardTaskIn[];
  tickets: BoardTicketIn[];
}

const DAY = 86_400_000;
const nights = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);
const ARRIVING = ['hold', 'confirmed'];

/**
 * One row per room for the day, most urgent first: an arrival whose room is
 * not ready, then a turnaround still occupied, then departures to clean,
 * stayovers, other dirty rooms, out of order, and ready rooms last.
 */
export function boardRows(
  rooms: BoardRoomIn[], stays: BoardStayIn[], tasks: BoardTaskIn[], tickets: BoardTicketIn[], today: string,
): BoardRow[] {
  const rows = rooms.map((room) => {
    const mine = stays.filter((s) => s.roomId === room.id);
    const arrival = mine.find((s) => s.checkIn === today && ARRIVING.includes(s.status))
      ?? mine.find((s) => s.checkIn === today && s.status === 'checked_in');
    const leaving = mine.find((s) => s.checkOut === today && (s.status === 'checked_in' || s.status === 'checked_out'));
    const staying = mine.find((s) => s.status === 'checked_in' && s.checkIn < today && s.checkOut > today);
    const arrivedAlready = arrival?.status === 'checked_in';

    let occupancy: Occupancy = 'vacant';
    if (staying) occupancy = 'stayover';
    else if (leaving && arrival && !arrivedAlready) occupancy = 'turnaround';
    else if (leaving) occupancy = leaving.status === 'checked_in' ? 'departing' : 'departed';
    else if (arrival && !arrivedAlready) occupancy = 'arriving';
    else if (arrivedAlready) occupancy = 'stayover';

    const occupied = occupancy === 'stayover' || occupancy === 'departing'
      || (occupancy === 'turnaround' && leaving?.status === 'checked_in');
    const ready = isReady(room.hkStatus);
    const waitingArrival = !!arrival && !arrivedAlready;
    const ooo = room.hkStatus === 'out_of_order';

    let rank: number;
    let headline: string;
    if (ooo) {
      rank = waitingArrival ? 0 : 6;
      headline = waitingArrival ? 'Out of order, with an arrival today: move the booking'
        : `Out of order${room.outOfOrderUntil ? ` until ${room.outOfOrderUntil}` : ''}`;
    } else if (waitingArrival && !ready && !occupied) {
      rank = 0; headline = occupancy === 'turnaround' ? 'Guest left, arrival today: clean first' : 'Arrival today, not ready';
    } else if (occupancy === 'turnaround' && occupied) {
      rank = 1; headline = 'Guest leaves and another arrives today';
    } else if (occupancy === 'departed' && !ready) {
      rank = 2; headline = 'Guest has left: to clean';
    } else if (occupancy === 'departing') {
      rank = 3; headline = 'Guest leaves today';
    } else if (occupancy === 'stayover') {
      rank = 4; headline = 'Stayover';
    } else if (!ready) {
      rank = 5; headline = 'Vacant, to clean';
    } else {
      rank = 7;
      headline = waitingArrival ? `Ready for today's arrival` : 'Ready';
    }

    return {
      roomId: room.id, name: room.name, floor: room.floor, roomTypeName: room.roomTypeName, active: room.active,
      hkStatus: room.hkStatus, hkStatusAt: room.hkStatusAt, outOfOrderReason: room.outOfOrderReason,
      outOfOrderUntil: room.outOfOrderUntil, occupancy, occupied,
      arrival: arrival && !arrivedAlready
        ? { reservationId: arrival.id, adults: arrival.adults, children: arrival.children, vip: arrival.vip, nights: nights(arrival.checkIn, arrival.checkOut) }
        : null,
      ready, rank, headline,
      tasks: tasks.filter((t) => t.roomId === room.id),
      tickets: tickets.filter((t) => t.roomId === room.id),
      sortKey: room.sortKey,
    };
  });
  return rows
    .sort((a, b) => a.rank - b.rank || Number(!!b.arrival?.vip) - Number(!!a.arrival?.vip) || a.sortKey - b.sortKey)
    .map((r) => {
      const out: Partial<typeof r> = { ...r };
      delete out.sortKey;
      return out as BoardRow;
    });
}

export interface BoardSummary { toClean: number; arrivals: number; arrivalsReady: number; outOfOrder: number; openTasks: number; openTickets: number }

export function boardSummary(rows: BoardRow[], tickets: BoardTicketIn[]): BoardSummary {
  const arriving = rows.filter((r) => r.arrival);
  return {
    toClean: rows.filter((r) => r.hkStatus === 'dirty').length,
    arrivals: arriving.length,
    arrivalsReady: arriving.filter((r) => r.ready).length,
    outOfOrder: rows.filter((r) => r.hkStatus === 'out_of_order').length,
    openTasks: rows.reduce((n, r) => n + r.tasks.filter((t) => t.status === 'open' || t.status === 'in_progress').length, 0),
    openTickets: tickets.filter((t) => OPEN_TICKET_STATUSES.includes(t.status)).length,
  };
}
