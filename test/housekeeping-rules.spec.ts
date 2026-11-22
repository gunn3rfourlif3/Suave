import {
  boardRows, boardSummary, BoardRoomIn, BoardStayIn, outOfOrderProblem, roomTransitionProblem, taskTransitionProblem,
  ticketTransitionProblem,
} from '../src/modules/housekeeping/housekeeping.rules';

const today = '2026-11-25';
let n = 0;
const room = (o: Partial<BoardRoomIn> = {}): BoardRoomIn => ({
  id: `rm${++n}`, name: `Room ${n}`, floor: null, roomTypeName: 'Suite', sortKey: n, active: true,
  hkStatus: 'clean', hkStatusAt: '2026-11-25T06:00:00.000Z', outOfOrderReason: null, outOfOrderUntil: null, ...o,
});
const stay = (roomId: string, o: Partial<BoardStayIn> = {}): BoardStayIn => ({
  id: `r${++n}`, roomId, status: 'confirmed', checkIn: today, checkOut: '2026-11-27', adults: 2, children: 0, vip: false, ...o,
});

describe('room status transitions', () => {
  const owner = ['vendor_owner'];
  const hk = ['housekeeping'];
  const desk = ['front_desk'];
  const mx = ['maintenance'];

  it('lets housekeeping clean, but not sign off its own work', () => {
    expect(roomTransitionProblem('dirty', 'clean', hk)).toBeNull();
    expect(roomTransitionProblem('clean', 'inspected', hk)).toMatch(/^Only an owner or manager/);
    expect(roomTransitionProblem('clean', 'inspected', ['manager'])).toBeNull();
  });

  it('refuses steps that skip the work', () => {
    expect(roomTransitionProblem('dirty', 'inspected', owner)).toBe('Clean the room before it is inspected.');
    expect(roomTransitionProblem('inspected', 'clean', owner)).toMatch(/already inspected/);
    expect(roomTransitionProblem('clean', 'clean', owner)).toMatch(/already clean/);
  });

  it('lets the desk mark a ready room dirty but not clean one', () => {
    expect(roomTransitionProblem('inspected', 'dirty', desk)).toBeNull();
    expect(roomTransitionProblem('dirty', 'clean', desk)).toMatch(/^Only housekeeping/);
    expect(roomTransitionProblem('clean', 'dirty', mx)).toMatch(/^Only the front desk/);
  });

  it('takes a room out of order only with a reason, and only for someone who can fix it', () => {
    expect(roomTransitionProblem('clean', 'out_of_order', mx, { reason: 'Geyser burst' })).toBeNull();
    expect(roomTransitionProblem('clean', 'out_of_order', mx, { reason: '  ' })).toBe('Say why the room is out of order.');
    expect(roomTransitionProblem('dirty', 'out_of_order', hk, { reason: 'Leak' })).toMatch(/^Only an owner, manager or maintenance/);
    expect(roomTransitionProblem('dirty', 'out_of_order', desk, { reason: 'Leak' })).toMatch(/^Only/);
  });

  it('brings a room back from out of order as dirty, never straight to ready', () => {
    expect(roomTransitionProblem('out_of_order', 'dirty', mx)).toBeNull();
    expect(roomTransitionProblem('out_of_order', 'clean', owner)).toMatch(/return it as dirty/);
    expect(roomTransitionProblem('out_of_order', 'inspected', owner)).toMatch(/return it as dirty/);
    expect(roomTransitionProblem('out_of_order', 'dirty', hk)).toMatch(/^Only/);
  });

  it('refuses an unknown status', () => {
    expect(roomTransitionProblem('clean', 'sparkling' as any, owner)).toBe('Unknown room status.');
  });
});

describe('task and ticket transitions', () => {
  it('finishes a task once', () => {
    expect(taskTransitionProblem('open', 'in_progress')).toBeNull();
    expect(taskTransitionProblem('in_progress', 'done')).toBeNull();
    expect(taskTransitionProblem('open', 'done')).toBeNull();
    expect(taskTransitionProblem('done', 'open')).toMatch(/is done/);
    expect(taskTransitionProblem('cancelled', 'open')).toMatch(/cancelled/);
  });

  it('reopens a resolved ticket but not a cancelled one', () => {
    expect(ticketTransitionProblem('open', 'waiting')).toBeNull();
    expect(ticketTransitionProblem('waiting', 'resolved')).toBeNull();
    expect(ticketTransitionProblem('resolved', 'open')).toBeNull();
    expect(ticketTransitionProblem('resolved', 'cancelled')).toMatch(/cannot go to cancelled/);
    expect(ticketTransitionProblem('waiting', 'open')).toMatch(/cannot go to open/);
    expect(ticketTransitionProblem('cancelled', 'open')).toMatch(/Report a new one/);
  });
});

describe('out of order and selling', () => {
  const r = { name: 'Fynbos', hkStatus: 'out_of_order' as const, outOfOrderUntil: '2026-11-28' };
  it('refuses arrivals before the room is back, and allows them from the night it is', () => {
    expect(outOfOrderProblem(r, '2026-11-27')).toMatch(/out of order until 2026-11-28/);
    expect(outOfOrderProblem(r, '2026-11-28')).toBeNull();
  });
  it('refuses everything when there is no return date', () => {
    expect(outOfOrderProblem({ ...r, outOfOrderUntil: null }, '2027-06-01')).toMatch(/until further notice/);
  });
  it('ignores rooms in service', () => {
    expect(outOfOrderProblem({ ...r, hkStatus: 'dirty' }, today)).toBeNull();
  });
});

describe('the board', () => {
  it('puts an arrival into a dirty room first and a ready room last', () => {
    const ready = room({ hkStatus: 'inspected' });
    const dirtyArrival = room({ hkStatus: 'dirty' });
    const vacantDirty = room({ hkStatus: 'dirty' });
    const rows = boardRows([ready, vacantDirty, dirtyArrival], [stay(dirtyArrival.id)], [], [], today);
    expect(rows.map((x) => x.roomId)).toEqual([dirtyArrival.id, vacantDirty.id, ready.id]);
    expect(rows[0]).toMatchObject({ occupancy: 'arriving', ready: false, rank: 0, headline: 'Arrival today, not ready' });
    expect(rows[0].arrival).toMatchObject({ adults: 2, nights: 2, vip: false });
  });

  it('tells departures, turnarounds and stayovers apart', () => {
    const departing = room({ hkStatus: 'clean' });
    const departed = room({ hkStatus: 'dirty' });
    const turnaround = room({ hkStatus: 'clean' });
    const stayover = room({ hkStatus: 'clean' });
    const rows = boardRows([departing, departed, turnaround, stayover], [
      stay(departing.id, { status: 'checked_in', checkIn: '2026-11-22', checkOut: today }),
      stay(departed.id, { status: 'checked_out', checkIn: '2026-11-22', checkOut: today }),
      stay(turnaround.id, { status: 'checked_in', checkIn: '2026-11-22', checkOut: today }),
      stay(turnaround.id, { status: 'confirmed', checkIn: today, checkOut: '2026-11-26', vip: true }),
      stay(stayover.id, { status: 'checked_in', checkIn: '2026-11-23', checkOut: '2026-11-27' }),
    ], [], [], today);
    const by = new Map(rows.map((x) => [x.roomId, x]));
    expect(by.get(departing.id)).toMatchObject({ occupancy: 'departing', occupied: true, rank: 3 });
    expect(by.get(departed.id)).toMatchObject({ occupancy: 'departed', occupied: false, rank: 2 });
    expect(by.get(turnaround.id)).toMatchObject({ occupancy: 'turnaround', occupied: true, rank: 1 });
    expect(by.get(turnaround.id)!.arrival).toMatchObject({ vip: true, nights: 1 });
    expect(by.get(stayover.id)).toMatchObject({ occupancy: 'stayover', occupied: true, rank: 4 });
    expect(rows.map((x) => x.rank)).toEqual([1, 2, 3, 4]);
  });

  it('treats an arrival already shown in as a stayover, not an arrival to prepare', () => {
    const rm = room({ hkStatus: 'clean' });
    const [row] = boardRows([rm], [stay(rm.id, { status: 'checked_in' })], [], [], today);
    expect(row).toMatchObject({ occupancy: 'stayover', arrival: null });
  });

  it('raises an out-of-order room with an arrival to the top, and leaves a quiet one below the dirty rooms', () => {
    const blocked = room({ hkStatus: 'out_of_order', outOfOrderReason: 'Leak' });
    const quiet = room({ hkStatus: 'out_of_order', outOfOrderReason: 'Paint', outOfOrderUntil: '2026-12-01' });
    const dirty = room({ hkStatus: 'dirty' });
    const rows = boardRows([quiet, dirty, blocked], [stay(blocked.id)], [], [], today);
    expect(rows.map((x) => x.roomId)).toEqual([blocked.id, dirty.id, quiet.id]);
    expect(rows[0].headline).toMatch(/move the booking/);
    expect(rows[2].headline).toBe('Out of order until 2026-12-01');
  });

  it('puts a VIP arrival ahead of an ordinary one of the same urgency', () => {
    const a = room({ hkStatus: 'dirty' });
    const b = room({ hkStatus: 'dirty' });
    const rows = boardRows([a, b], [stay(a.id), stay(b.id, { vip: true })], [], [], today);
    expect(rows.map((x) => x.roomId)).toEqual([b.id, a.id]);
  });

  it('ignores enquiries and cancelled stays, and attaches tasks and tickets to their rooms', () => {
    const rm = room({ hkStatus: 'dirty' });
    const rows = boardRows([rm], [stay(rm.id, { status: 'enquiry' }), stay(rm.id, { status: 'cancelled' })], [
      { id: 't1', roomId: rm.id, kind: 'departure_clean', status: 'open', priority: 'normal', dueDate: today, assignedUserId: null, assigneeName: null, note: null },
      { id: 't2', roomId: 'elsewhere', kind: 'turndown', status: 'open', priority: 'normal', dueDate: today, assignedUserId: null, assigneeName: null, note: null },
    ], [{ id: 'k1', roomId: rm.id, title: 'Tap drips', priority: 'low', status: 'open' }], today);
    expect(rows[0]).toMatchObject({ occupancy: 'vacant', arrival: null, rank: 5 });
    expect(rows[0].tasks.map((t) => t.id)).toEqual(['t1']);
    expect(rows[0].tickets.map((t) => t.id)).toEqual(['k1']);
    expect(rows[0]).not.toHaveProperty('sortKey');
  });

  it('summarises the day from the same rows', () => {
    const a = room({ hkStatus: 'dirty' });
    const b = room({ hkStatus: 'inspected' });
    const c = room({ hkStatus: 'out_of_order', outOfOrderReason: 'Leak' });
    const rows = boardRows([a, b, c], [stay(a.id), stay(b.id)], [
      { id: 't1', roomId: a.id, kind: 'departure_clean', status: 'in_progress', priority: 'high', dueDate: today, assignedUserId: null, assigneeName: null, note: null },
      { id: 't2', roomId: b.id, kind: 'turndown', status: 'done', priority: 'normal', dueDate: today, assignedUserId: null, assigneeName: null, note: null },
    ], [], today);
    expect(boardSummary(rows, [
      { id: 'k1', roomId: c.id, title: 'Leak', priority: 'urgent', status: 'waiting' },
      { id: 'k2', roomId: null, title: 'Pool pump', priority: 'normal', status: 'resolved' },
    ])).toEqual({ toClean: 1, arrivals: 2, arrivalsReady: 1, outOfOrder: 1, openTasks: 1, openTickets: 1 });
  });
});
