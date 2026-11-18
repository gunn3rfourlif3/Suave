import * as api from '../src/modules/reservations/reservation-status';
import * as web from '../web/lib/reservation-status';

/**
 * web/lib/reservation-status.ts is a hand copy of the API's status machine. If
 * they drift, the calendar offers a button the API refuses, or hides one it allows.
 */
describe('web reservation statuses match the API', () => {
  it('same statuses, active set and labels', () => {
    expect([...web.STATUSES]).toEqual([...api.STATUSES]);
    expect([...web.ACTIVE_STATUSES]).toEqual([...api.ACTIVE_STATUSES]);
    expect(web.STATUS_LABELS).toEqual(api.STATUS_LABELS);
  });

  it('same transitions', () => {
    expect(web.TRANSITIONS).toEqual(api.TRANSITIONS);
  });

  it('agrees on which bookings can still change', () => {
    for (const s of api.STATUSES) expect(web.isChangeable(s)).toBe(api.changeProblem(s, {}) === null);
  });

  it('has a colour and an action label for every status', () => {
    for (const s of api.STATUSES) {
      expect(web.STATUS_BAR[s]).toBeTruthy();
      expect(web.ACTION_LABELS[s]).toBeTruthy();
    }
  });
});
