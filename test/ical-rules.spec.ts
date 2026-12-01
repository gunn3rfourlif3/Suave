import {
  buildIcal, covered, eventKind, exportFor, ExportStay, feedProblem, feedUrlProblem, fold, importedGuestName, isPrivateAddress,
  KnownEvent, maskUrl, ParsedEvent, parseIcal, planEvent, planMissing, RoomBooking, sourceFromUrl,
} from '../src/modules/ical/ical.rules';
import { addDays } from '../src/modules/rates/quote.engine';

const today = '2026-11-27';
const d = (n: number) => addDays(today, n);
const ev = (o: Partial<ParsedEvent> = {}): ParsedEvent => ({ uid: 'u1', start: d(10), end: d(13), summary: 'Reserved', cancelled: false, ...o });
const bk = (o: Partial<RoomBooking> = {}): RoomBooking => ({ id: 'r-suave', reference: 'KH-AAAAA', checkIn: d(10), checkOut: d(13), ...o });
const known = (o: Partial<KnownEvent> = {}): KnownEvent => ({
  id: 'e1', uid: 'u1', checkIn: d(10), checkOut: d(13), state: 'booked', reservationId: 'r-imp', reservationStatus: 'confirmed',
  reservationCheckIn: d(10), reservationCheckOut: d(13), ...o,
});

const AIRBNB = [
  'BEGIN:VCALENDAR',
  'PRODID:-//Airbnb Inc//Hosting Calendar 1.0//EN',
  'CALSCALE:GREGORIAN',
  'VERSION:2.0',
  'BEGIN:VEVENT',
  'DTEND;VALUE=DATE:20261213',
  'DTSTART;VALUE=DATE:20261210',
  'UID:1418fb94e984-8e1fa1c2bd1ba1e1d2a1a0bd3d2f3d9c@airbnb.com',
  'DESCRIPTION:Reservation URL: https://www.airbnb.com/hosting/reservations/details/HMABCDEF\\nPhone Number (Last 4 Digits): 1234',
  'SUMMARY:Reserved',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'DTEND;VALUE=DATE:20270105',
  'DTSTART;VALUE=DATE:20270101',
  'UID:7f662ec65913-0a6b5a4a0c3d8d9f8e7f6a5b4c3d2e1f@airbnb.com',
  'SUMMARY:Airbnb (Not available)',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

describe('calendar sync rules', () => {
  describe('reading a feed', () => {
    it('reads an Airbnb export: dates, UIDs, summaries', () => {
      const r = parseIcal(AIRBNB);
      expect(r.calendar).toBe(true);
      expect(r.skipped).toBe(0);
      expect(r.events).toEqual([
        { uid: '1418fb94e984-8e1fa1c2bd1ba1e1d2a1a0bd3d2f3d9c@airbnb.com', start: '2026-12-10', end: '2026-12-13', summary: 'Reserved', cancelled: false },
        { uid: '7f662ec65913-0a6b5a4a0c3d8d9f8e7f6a5b4c3d2e1f@airbnb.com', start: '2027-01-01', end: '2027-01-05', summary: 'Airbnb (Not available)', cancelled: false },
      ]);
    });

    it('unfolds continued lines and unescapes text, with LF or CRLF', () => {
      const text = 'BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:abc\n  -def\nDTSTART;VALUE=DATE:20261201\nDTEND;VALUE=DATE:20261203\nSUMMARY:Closed\\, sorry\\; back\n\tsoon\nEND:VEVENT\nEND:VCALENDAR\n';
      const [e] = parseIcal(text).events;
      expect(e.uid).toBe('abc -def');
      expect(e.summary).toBe('Closed, sorry; backsoon');
    });

    it('reads date-times as the day written, and a DURATION or a missing end', () => {
      const text = [
        'BEGIN:VCALENDAR',
        'BEGIN:VEVENT', 'UID:a', 'DTSTART;TZID=Africa/Johannesburg:20261201T140000', 'DTEND;TZID=Africa/Johannesburg:20261204T100000', 'END:VEVENT',
        'BEGIN:VEVENT', 'UID:b', 'DTSTART:20261210T120000Z', 'DURATION:P1W', 'END:VEVENT',
        'BEGIN:VEVENT', 'UID:c', 'DTSTART;VALUE=DATE:20261220', 'END:VEVENT',
        'END:VCALENDAR',
      ].join('\r\n');
      expect(parseIcal(text).events.map((e) => [e.uid, e.start, e.end])).toEqual([
        ['a', '2026-12-01', '2026-12-04'], ['b', '2026-12-10', '2026-12-17'], ['c', '2026-12-20', '2026-12-21'],
      ]);
    });

    it('skips events it cannot read and marks cancelled ones', () => {
      const text = [
        'BEGIN:VCALENDAR',
        'BEGIN:VEVENT', 'UID:bad-date', 'DTSTART;VALUE=DATE:20261332', 'END:VEVENT',
        'BEGIN:VEVENT', 'UID:backwards', 'DTSTART;VALUE=DATE:20261205', 'DTEND;VALUE=DATE:20261201', 'END:VEVENT',
        'BEGIN:VEVENT', 'UID:bad-end', 'DTSTART;VALUE=DATE:20261205', 'DTEND:soon', 'END:VEVENT',
        'BEGIN:VEVENT', 'UID:gone', 'STATUS:CANCELLED', 'DTSTART;VALUE=DATE:20261205', 'DTEND;VALUE=DATE:20261207', 'END:VEVENT',
        'END:VCALENDAR',
      ].join('\r\n');
      const r = parseIcal(text);
      expect(r.skipped).toBe(3);
      expect(r.events).toEqual([{ uid: 'gone', start: '2026-12-05', end: '2026-12-07', summary: '', cancelled: true }]);
    });

    it('gives an event with no UID a stable one from its dates', () => {
      const [e] = parseIcal('BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART;VALUE=DATE:20261201\r\nDTEND;VALUE=DATE:20261202\r\nEND:VEVENT\r\nEND:VCALENDAR').events;
      expect(e.uid).toBe('no-uid:2026-12-01:2026-12-02');
    });

    it('an error page is not a calendar, so it changes nothing', () => {
      const r = parseIcal('<html><body>Please sign in</body></html>');
      expect(r.calendar).toBe(false);
      expect(feedProblem(r)).toMatch(/did not return a calendar/);
      expect(feedProblem(parseIcal('BEGIN:VCALENDAR\r\nEND:VCALENDAR'))).toBeNull();
    });
  });

  describe('what an event is', () => {
    it('Airbnb says Reserved for a booking and Not available for anything else', () => {
      expect(eventKind('airbnb', 'Reserved')).toBe('reservation');
      expect(eventKind('airbnb', 'Airbnb (Not available)')).toBe('block');
    });
    it('Booking.com does not say, so everything from it is a block', () => {
      expect(eventKind('booking_com', 'CLOSED - Not available')).toBe('block');
      expect(eventKind('booking_com', 'Jane Smith')).toBe('block');
    });
    it('imported bookings carry no guest name', () => {
      expect(importedGuestName('airbnb', 'reservation')).toBe('Airbnb guest');
      expect(importedGuestName('booking_com', 'block')).toBe('Closed on Booking.com');
    });
    it('covered means every night is under some booking', () => {
      const s = { checkIn: d(1), checkOut: d(5) };
      expect(covered(s, [bk({ checkIn: d(0), checkOut: d(3) }), bk({ checkIn: d(3), checkOut: d(6) })])).toBe(true);
      expect(covered(s, [bk({ checkIn: d(0), checkOut: d(3) }), bk({ checkIn: d(4), checkOut: d(6) })])).toBe(false);
    });
  });

  describe('planning an event', () => {
    const plan = (o: Partial<Parameters<typeof planEvent>[0]>) =>
      planEvent({ event: ev(), source: 'airbnb', known: null, others: [], today, ...o });

    it('a new event on free nights is imported', () => {
      expect(plan({})).toEqual({ action: 'import', kind: 'reservation' });
      expect(plan({ event: ev({ summary: 'Airbnb (Not available)' }) })).toEqual({ action: 'import', kind: 'block' });
    });

    it('a past event never seen is skipped; one seen before is kept as it was', () => {
      expect(plan({ event: ev({ start: d(-5), end: d(-2) }) })).toEqual({ action: 'skip' });
      expect(plan({ event: ev({ start: d(-5), end: d(0) }) })).toEqual({ action: 'skip' });
      expect(plan({ event: ev({ start: d(-5), end: d(-2) }), known: known({ state: 'echo', reservationId: null }) })).toEqual({ action: 'keep', state: 'echo' });
    });

    it("a block wholly under Suave's own bookings is an echo of Suave's export", () => {
      const others = [bk({ checkIn: d(9), checkOut: d(11) }), bk({ id: 'r2', checkIn: d(11), checkOut: d(14) })];
      expect(plan({ event: ev({ summary: 'Airbnb (Not available)' }), others })).toEqual({ action: 'echo', kind: 'block' });
      expect(plan({ source: 'booking_com', event: ev({ summary: 'CLOSED - Not available' }), others })).toEqual({ action: 'echo', kind: 'block' });
    });

    it('an Airbnb booking over a Suave booking is a conflict, even when wholly covered', () => {
      const p = plan({ others: [bk({ checkIn: d(8), checkOut: d(15) })] });
      expect(p).toMatchObject({ action: 'conflict', kind: 'reservation', with: { reference: 'KH-AAAAA' } });
      expect((p as any).note).toMatch(/Airbnb has a booking on nights KH-AAAAA already holds/);
    });

    it('a block that only partly overlaps is a conflict, naming the earliest booking in the way', () => {
      const p = plan({
        source: 'booking_com', event: ev({ summary: 'CLOSED - Not available', start: d(10), end: d(16) }),
        others: [bk({ id: 'late', reference: 'KH-LATER', checkIn: d(14), checkOut: d(15) }), bk({ checkIn: d(9), checkOut: d(12) })],
      });
      expect(p).toMatchObject({ action: 'conflict', kind: 'block', with: { reference: 'KH-AAAAA' } });
    });

    it('a booked event in place is kept; with new dates it moves, unless the new nights are taken', () => {
      expect(plan({ known: known() })).toEqual({ action: 'keep', state: 'booked' });
      const later = ev({ start: d(11), end: d(14) });
      expect(plan({ event: later, known: known() })).toEqual({ action: 'move', kind: 'reservation' });
      expect(plan({ event: later, known: known(), others: [bk({ checkIn: d(13), checkOut: d(15) })] }))
        .toMatchObject({ action: 'conflict', with: { reference: 'KH-AAAAA' } });
    });

    it('a refused move is tried again, and clears once the booking is in place', () => {
      const stuck = known({ state: 'conflict', checkIn: d(11), checkOut: d(14) });
      expect(plan({ event: ev({ start: d(11), end: d(14) }), known: stuck })).toEqual({ action: 'move', kind: 'reservation' });
      expect(plan({ event: ev(), known: stuck })).toEqual({ action: 'keep', state: 'booked' });
    });

    it('a stay that has begun, or that the desk cancelled, belongs to the desk', () => {
      const moved = ev({ start: d(11), end: d(14) });
      for (const s of ['checked_in', 'checked_out', 'no_show', 'cancelled']) {
        expect(plan({ event: moved, known: known({ reservationStatus: s }) })).toEqual({ action: 'keep', state: 'booked' });
      }
    });

    it('a dismissed conflict stays dismissed until the channel changes its dates', () => {
      const k = known({ state: 'dismissed', reservationId: null, reservationStatus: null });
      const others = [bk()];
      expect(plan({ known: k, others })).toEqual({ action: 'keep', state: 'dismissed' });
      expect(plan({ event: ev({ end: d(14) }), known: k, others })).toMatchObject({ action: 'conflict' });
    });

    it('an earlier conflict is looked at again, and imports once the nights are free', () => {
      expect(plan({ known: known({ state: 'conflict', reservationId: null, reservationStatus: null }) })).toEqual({ action: 'import', kind: 'reservation' });
    });

    it('a removed event that comes back is imported again', () => {
      expect(plan({ known: known({ state: 'removed', reservationStatus: 'cancelled' }) })).toEqual({ action: 'import', kind: 'reservation' });
    });
  });

  describe('when the feed stops listing an event', () => {
    it('a future imported booking is cancelled', () => {
      expect(planMissing(known(), today)).toBe('cancel');
      expect(planMissing(known({ state: 'conflict' }), today)).toBe('cancel');
    });
    it('a stay that has begun, or is over, is left alone: channels drop old events', () => {
      expect(planMissing(known({ reservationStatus: 'checked_in' }), today)).toBe('keep');
      expect(planMissing(known({ checkIn: d(-3), checkOut: d(0) }), today)).toBe('keep');
    });
    it('anything else is marked removed, once', () => {
      expect(planMissing(known({ reservationStatus: 'cancelled' }), today)).toBe('remove');
      expect(planMissing(known({ state: 'echo', reservationId: null }), today)).toBe('remove');
      expect(planMissing(known({ state: 'conflict', reservationId: null }), today)).toBe('remove');
      expect(planMissing(known({ state: 'removed' }), today)).toBe('keep');
    });
  });

  describe("writing Suave's calendar", () => {
    const stays: ExportStay[] = [
      { id: 's1', checkIn: d(1), checkOut: d(3), source: 'direct', status: 'confirmed' },
      { id: 's2', checkIn: d(5), checkOut: d(7), source: 'airbnb', status: 'confirmed' },
      { id: 's3', checkIn: d(8), checkOut: d(9), source: 'booking_com', status: 'hold' },
      { id: 's4', checkIn: d(2), checkOut: d(4), source: 'website', status: 'cancelled' },
      { id: 's5', checkIn: d(-1), checkOut: d(2), source: 'phone', status: 'checked_in' },
      { id: 's6', checkIn: d(-60), checkOut: d(-40), source: 'phone', status: 'confirmed' },
      { id: 's7', checkIn: d(9), checkOut: d(10), source: 'other', status: 'enquiry' },
    ];
    const ids = (channel: 'all' | 'airbnb' | 'booking_com') =>
      exportFor({ channel, stays, outOfOrder: null, today, host: 'suave.test' }).map((e) => e.uid.split('@')[0]);

    it('carries the active stays, not cancelled, enquiries or long past', () => {
      expect(ids('all')).toEqual(['s5', 's1', 's2', 's3']);
    });

    it("a channel's own feed leaves out what came from it", () => {
      expect(ids('airbnb')).toEqual(['s5', 's1', 's3']);
      expect(ids('booking_com')).toEqual(['s5', 's1', 's2']);
    });

    it('says Reserved, never who', () => {
      const out = exportFor({ channel: 'all', stays, outOfOrder: null, today, host: 'suave.test' });
      expect(new Set(out.map((e) => e.summary))).toEqual(new Set(['Reserved']));
    });

    it('closes an out-of-order room until it is back, or for a year', () => {
      const back = exportFor({ channel: 'all', stays: [], outOfOrder: { from: d(-2), until: d(4) }, today, host: 'h' });
      expect(back).toEqual([{ uid: `out-of-order-${today}@h`, start: today, end: d(4), summary: 'Not available' }]);
      const open = exportFor({ channel: 'all', stays: [], outOfOrder: { from: today, until: null }, today, host: 'h' });
      expect(open[0].end).toBe(d(365));
      expect(exportFor({ channel: 'all', stays: [], outOfOrder: { from: d(-9), until: today }, today, host: 'h' })).toEqual([]);
    });

    it('is valid iCalendar: CRLF, folded lines, escaped text, all-day dates', () => {
      const text = buildIcal({
        name: 'Kloof House · Fynbos, the long room; with a name long enough to need folding across lines',
        events: [{ uid: 's1@suave.test', start: '2026-12-01', end: '2026-12-03', summary: 'Reserved' }],
        now: new Date('2026-11-27T10:00:00.000Z'),
      });
      expect(text.endsWith('\r\n')).toBe(true);
      expect(text.replace(/\r\n/g, '')).not.toMatch(/\n/);
      for (const line of text.split('\r\n')) expect(Buffer.byteLength(line, 'utf8')).toBeLessThanOrEqual(75);
      expect(text).toContain('DTSTART;VALUE=DATE:20261201');
      expect(text).toContain('DTSTAMP:20261127T100000Z');
      expect(text).toMatch(/X-WR-CALNAME:Kloof House · Fynbos\\, the long room\\; with/);
    });

    it('round-trips through the reader', () => {
      const events = exportFor({ channel: 'all', stays, outOfOrder: { from: d(20), until: d(25) }, today, host: 'suave.test' });
      const back = parseIcal(buildIcal({ name: 'Room', events, now: new Date() }));
      expect(back.calendar).toBe(true);
      expect(back.events.map((e) => ({ uid: e.uid, start: e.start, end: e.end, summary: e.summary })))
        .toEqual(events.map((e) => ({ uid: e.uid, start: e.start, end: e.end, summary: e.summary })));
    });

    it('folds by octets, never splitting a character', () => {
      const long = `SUMMARY:${'é'.repeat(80)}`;
      const lines = fold(long).split('\r\n');
      for (const l of lines) expect(Buffer.byteLength(l, 'utf8')).toBeLessThanOrEqual(75);
      expect(lines.map((l, i) => (i ? l.slice(1) : l)).join('')).toBe(long);
    });

    it('Suave reading its own export of an Airbnb-free feed sees only echoes', () => {
      // Airbnb reads airbnb.ics and blocks those nights; its export then lists
      // them back as Not available. They must not come back as bookings.
      const suave = [bk({ id: 's1', checkIn: d(1), checkOut: d(3) }), bk({ id: 's3', reference: 'KH-BBBBB', checkIn: d(8), checkOut: d(9) })];
      for (const e of exportFor({ channel: 'airbnb', stays, outOfOrder: null, today, host: 'h' })) {
        if (e.end <= today) continue;
        const p = planEvent({ event: { uid: e.uid, start: e.start, end: e.end, summary: 'Airbnb (Not available)', cancelled: false }, source: 'airbnb', known: null, others: [...suave, bk({ id: 's5', checkIn: d(-1), checkOut: d(2) })], today });
        expect(p).toEqual({ action: 'echo', kind: 'block' });
      }
    });
  });

  describe('feed addresses', () => {
    it('knows the channels by their hosts', () => {
      expect(sourceFromUrl('https://www.airbnb.co.za/calendar/ical/123.ics?s=abc')).toBe('airbnb');
      expect(sourceFromUrl('https://www.airbnb.com/calendar/ical/123.ics')).toBe('airbnb');
      expect(sourceFromUrl('https://admin.booking.com/hotel/hoteladmin/ical.html?t=abc')).toBe('booking_com');
      expect(sourceFromUrl('https://notbooking.com.evil.test/x')).toBe('other');
      expect(sourceFromUrl('nonsense')).toBe('other');
    });

    it('fetches https addresses on public hosts only', () => {
      expect(feedUrlProblem('https://www.airbnb.com/calendar/ical/1.ics?s=x')).toBeNull();
      expect(feedUrlProblem('http://www.airbnb.com/calendar/ical/1.ics')).toMatch(/https/);
      expect(feedUrlProblem('ftp://x.test/a')).toMatch(/https/);
      expect(feedUrlProblem('https://user:pw@x.test/a')).toMatch(/user name/);
      expect(feedUrlProblem('https://x.test:8443/a')).toMatch(/port/);
      expect(feedUrlProblem('https://localhost/a')).toMatch(/full address/);
      expect(feedUrlProblem('https://10.0.0.5/a')).toMatch(/private/);
      expect(feedUrlProblem('https://[::1]/a')).toMatch(/private/);
      expect(feedUrlProblem('not a url')).toMatch(/not a web address/);
      expect(feedUrlProblem('http://localhost:4000/a.ics', { allowHttp: true })).toBeNull();
    });

    it('knows private and reserved addresses', () => {
      for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1']) {
        expect([ip, isPrivateAddress(ip)]).toEqual([ip, true]);
      }
      for (const ip of ['8.8.8.8', '172.32.0.1', '54.230.1.1', '2a03:2880:f12f:83:face:b00c::25de', '::ffff:8.8.8.8']) {
        expect([ip, isPrivateAddress(ip)]).toEqual([ip, false]);
      }
    });

    it('masks an address so the screen does not hand out the calendar', () => {
      const m = maskUrl('https://www.airbnb.com/calendar/ical/12345678.ics?s=0123456789abcdef');
      expect(m).toBe('https://www.airbnb.com/…cdef');
      expect(m).not.toContain('12345678');
    });
  });
});
