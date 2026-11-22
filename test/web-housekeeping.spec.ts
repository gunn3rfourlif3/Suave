import * as api from '../src/modules/housekeeping/housekeeping.rules';
import * as web from '../web/lib/housekeeping';

/**
 * web/lib/housekeeping.ts is a hand copy of the API's housekeeping rules. If
 * they drift, the board offers a housekeeper a button the API refuses, or
 * hides one they need.
 */
const ROLE_SETS = [
  ['vendor_owner'], ['manager'], ['front_desk'], ['housekeeping'], ['maintenance'], ['housekeeping', 'maintenance'], [],
];

describe('web housekeeping rules match the API', () => {
  it('has the same vocabularies and labels', () => {
    expect([...web.ROOM_STATUSES]).toEqual([...api.ROOM_STATUSES]);
    expect(web.ROOM_STATUS_LABELS).toEqual(api.ROOM_STATUS_LABELS);
    expect([...web.TASK_KINDS]).toEqual([...api.TASK_KINDS]);
    expect(web.TASK_KIND_LABELS).toEqual(api.TASK_KIND_LABELS);
    expect([...web.TICKET_STATUSES]).toEqual([...api.TICKET_STATUSES]);
    expect(web.TICKET_STATUS_LABELS).toEqual(api.TICKET_STATUS_LABELS);
    expect([...web.TICKET_PRIORITIES]).toEqual([...api.TICKET_PRIORITIES]);
    for (const k of ['REPAIRERS', 'CLEANERS', 'INSPECTORS', 'SOILERS'] as const) expect(web[k]).toEqual(api[k]);
  });

  it.each(ROLE_SETS)('offers %j exactly the room moves the API allows', (...roles) => {
    for (const from of api.ROOM_STATUSES) {
      const allowed = api.ROOM_STATUSES.filter((to) => api.roomTransitionProblem(from, to, roles, { reason: 'Leak' }) === null);
      expect([from, [...web.nextRoomStatuses(from, roles)].sort()]).toEqual([from, [...allowed].sort()]);
    }
  });

  it('offers exactly the ticket moves the API allows', () => {
    for (const from of api.TICKET_STATUSES) {
      const allowed = api.TICKET_STATUSES.filter((to) => api.ticketTransitionProblem(from, to) === null);
      expect([from, web.nextTicketStatuses(from)]).toEqual([from, allowed]);
    }
  });
});
