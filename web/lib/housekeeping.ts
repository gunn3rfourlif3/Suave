'use client';
import { req } from './api';

/**
 * A hand copy of the room-status vocabulary and transition rules in
 * src/modules/housekeeping/housekeeping.rules.ts (web/ cannot import from
 * src/). test/web-housekeeping.spec.ts fails if the two drift, so the board
 * never offers a button the API will refuse.
 */
export const ROOM_STATUSES = ['dirty', 'clean', 'inspected', 'out_of_order'] as const;
export type RoomStatus = (typeof ROOM_STATUSES)[number];
export const ROOM_STATUS_LABELS: Record<RoomStatus, string> = {
  dirty: 'Dirty', clean: 'Clean', inspected: 'Inspected', out_of_order: 'Out of order',
};

export const TASK_KINDS = ['departure_clean', 'stayover', 'turndown', 'inspection', 'deep_clean', 'other'] as const;
export type TaskKind = (typeof TASK_KINDS)[number];
export const TASK_KIND_LABELS: Record<TaskKind, string> = {
  departure_clean: 'Departure clean', stayover: 'Stayover service', turndown: 'Turndown',
  inspection: 'Inspection', deep_clean: 'Deep clean', other: 'Other',
};
export type TaskStatus = 'open' | 'in_progress' | 'done' | 'cancelled';

export const TICKET_STATUSES = ['open', 'in_progress', 'waiting', 'resolved', 'cancelled'] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];
export const TICKET_STATUS_LABELS: Record<TicketStatus, string> = {
  open: 'Open', in_progress: 'In progress', waiting: 'Waiting on parts', resolved: 'Resolved', cancelled: 'Cancelled',
};
export const TICKET_PRIORITIES = ['low', 'normal', 'urgent'] as const;
export type TicketPriority = (typeof TICKET_PRIORITIES)[number];

const MANAGE = ['vendor_owner', 'manager'];
export const REPAIRERS = [...MANAGE, 'maintenance'];
export const CLEANERS = [...MANAGE, 'housekeeping'];
export const INSPECTORS = MANAGE;
export const SOILERS = [...MANAGE, 'front_desk', 'housekeeping'];
const any = (roles: readonly string[], allowed: readonly string[]) => roles.some((r) => allowed.includes(r));

/** Which statuses this person may move a room to from here (out of order also needs a reason). */
export function nextRoomStatuses(from: RoomStatus, roles: readonly string[]): RoomStatus[] {
  if (from === 'out_of_order') return any(roles, REPAIRERS) ? ['dirty'] : [];
  const out: RoomStatus[] = [];
  if (from === 'dirty' && any(roles, CLEANERS)) out.push('clean');
  if (from === 'clean' && any(roles, INSPECTORS)) out.push('inspected');
  if (from !== 'dirty' && any(roles, SOILERS)) out.push('dirty');
  if (any(roles, REPAIRERS)) out.push('out_of_order');
  return out;
}

const TICKET_NEXT: Record<TicketStatus, readonly TicketStatus[]> = {
  open: ['in_progress', 'waiting', 'resolved', 'cancelled'],
  in_progress: ['open', 'waiting', 'resolved', 'cancelled'],
  waiting: ['in_progress', 'resolved', 'cancelled'],
  resolved: ['open'],
  cancelled: [],
};
export const nextTicketStatuses = (from: TicketStatus) => [...TICKET_NEXT[from]];

export type Occupancy = 'vacant' | 'arriving' | 'departing' | 'departed' | 'turnaround' | 'stayover';
export const OCCUPANCY_LABELS: Record<Occupancy, string> = {
  vacant: 'Vacant', arriving: 'Arriving', departing: 'Departing', departed: 'Departed', turnaround: 'Out and in', stayover: 'Stayover',
};

export interface BoardTask {
  id: string; roomId: string; kind: TaskKind; status: TaskStatus; priority: 'normal' | 'high'; dueDate: string;
  assignedUserId: string | null; assigneeName: string | null; note: string | null;
}
export interface BoardTicket { id: string; roomId: string | null; title: string; priority: TicketPriority; status: TicketStatus }
export interface BoardRoom {
  roomId: string; name: string; floor: string | null; roomTypeName: string; active: boolean;
  hkStatus: RoomStatus; hkStatusAt: string; outOfOrderReason: string | null; outOfOrderUntil: string | null;
  occupancy: Occupancy; occupied: boolean;
  arrival: { reservationId: string; adults: number; children: number; vip: boolean; nights: number } | null;
  ready: boolean; rank: number; headline: string; tasks: BoardTask[]; tickets: BoardTicket[];
}
export interface Board {
  property: { id: string; name: string; timezone: string; checkInTime: string };
  today: string; date: string;
  summary: { toClean: number; arrivals: number; arrivalsReady: number; outOfOrder: number; openTasks: number; openTickets: number };
  rooms: BoardRoom[];
  unassignedTickets: BoardTicket[];
}
export interface StaffMember { id: string; name: string | null; email: string | null; role: string }
export interface Ticket {
  id: string; propertyId: string; roomId: string | null; roomName: string | null; title: string; description: string | null;
  priority: TicketPriority; status: TicketStatus; assignedUserId: string | null; assigneeName: string | null;
  takesRoomOutOfOrder: boolean; reportedBy: string | null; resolvedAt: string | null; resolutionNote: string | null;
  createdAt: string; updatedAt: string; warnings?: string[];
}
export interface RoomEvent { id: string; from: RoomStatus | null; to: RoomStatus; reason: string | null; actor: string | null; at: string }

const json = (body: unknown) => ({ body: JSON.stringify(body) });

export const housekeeping = {
  board: (propertyId: string, date?: string) =>
    req<Board>(`/housekeeping/board?propertyId=${propertyId}${date ? `&date=${date}` : ''}`),
  staff: () => req<StaffMember[]>('/housekeeping/staff'),
  setStatus: (roomId: string, to: RoomStatus, reason?: string, until?: string | null) =>
    req<{ warnings: string[] }>(`/rooms/${roomId}/status`, { method: 'POST', ...json({ to, reason: reason || undefined, until: until || undefined }) }),
  history: (roomId: string) => req<RoomEvent[]>(`/rooms/${roomId}/status-history`),
  serviced: (roomId: string) => req(`/rooms/${roomId}/serviced`, { method: 'POST' }),
  createTask: (body: { roomId: string; kind: TaskKind; note?: string; priority?: 'normal' | 'high'; assignedUserId?: string | null; dueDate?: string }) =>
    req<BoardTask>('/housekeeping/tasks', { method: 'POST', ...json(body) }),
  updateTask: (id: string, body: { status?: TaskStatus; assignedUserId?: string | null; note?: string; priority?: 'normal' | 'high' }) =>
    req<BoardTask>(`/housekeeping/tasks/${id}`, { method: 'PATCH', ...json(body) }),
  tickets: (propertyId: string, all = false) =>
    req<Ticket[]>(`/maintenance/tickets?propertyId=${propertyId}${all ? '&show=all' : ''}`),
  createTicket: (body: {
    propertyId: string; roomId?: string | null; title: string; description?: string; priority?: TicketPriority;
    assignedUserId?: string | null; outOfOrder?: boolean; outOfOrderUntil?: string | null;
  }) => req<Ticket>('/maintenance/tickets', { method: 'POST', ...json(body) }),
  updateTicket: (id: string, body: Partial<{ status: TicketStatus; priority: TicketPriority; assignedUserId: string | null; resolutionNote: string; title: string; description: string }>) =>
    req<Ticket>(`/maintenance/tickets/${id}`, { method: 'PATCH', ...json(body) }),
};
