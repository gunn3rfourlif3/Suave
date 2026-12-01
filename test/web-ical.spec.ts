import * as api from '../src/modules/ical/ical.rules';
import * as web from '../web/lib/ical';

/** web/lib/ical.ts is a hand copy (web/ cannot import src/): fail when they drift. */
describe('web calendar sync labels', () => {
  it('names the channels as the API does', () => {
    expect(web.SOURCE_LABELS).toEqual(api.SOURCE_LABELS);
    expect(web.FEED_SOURCES).toEqual(api.FEED_SOURCES);
    expect(Object.keys(web.EXPORT_LABELS).sort()).toEqual([...api.EXPORT_CHANNELS].sort());
  });

  it('guesses the channel from an address as the API does', () => {
    for (const u of ['https://www.airbnb.co.za/calendar/ical/1.ics?s=a', 'https://airbnb.com/x', 'https://admin.booking.com/hotel/hoteladmin/ical.html?t=1',
      'https://booking.com.evil.test/x', 'https://calendar.google.com/x.ics', 'nonsense']) {
      expect([u, web.sourceFromUrl(u)]).toEqual([u, api.sourceFromUrl(u)]);
    }
  });

  it('summarises a sync by what happened', () => {
    const r = { ok: true, error: null, events: 4, imported: 1, moved: 0, cancelled: 0, conflicts: 1, echoes: 1, unchanged: 0, skipped: 1 };
    expect(web.syncSummary(r)).toBe('Synced: 1 imported, 1 conflict.');
    expect(web.syncSummary({ ...r, imported: 0, conflicts: 0 })).toBe('Synced: nothing new (4 events in the calendar).');
    expect(web.syncSummary({ ...r, ok: false, error: 'The channel answered 404.' })).toBe('The channel answered 404.');
  });
});
