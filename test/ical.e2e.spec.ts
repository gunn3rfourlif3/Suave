import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { bootE2eApp, E2eApp } from './support/e2e-app';
import { IcalFetcher } from '../src/modules/ical/ical.fetcher';
import { addDays } from '../src/modules/rates/quote.engine';
import { todayIn } from '../src/modules/rates/rates.service';

/**
 * Calendar sync and reports over HTTP as suave_app, with a fake OTA standing
 * in for Airbnb: a room's export is found by its token alone, says
 * "Reserved" and never who, and leaves out what came from the channel it is
 * for; an import makes a confirmed booking, recognises Suave's own nights as
 * an echo, refuses a clash as a conflict (never a double booking), follows
 * the channel's date change and cancellation, and an error page changes
 * nothing. Another vendor can see and touch none of it. The reports count
 * the nights and revenue sold.
 */
const run = process.env.DB_AVAILABLE === '1' ? describe : describe.skip;

const vcal = (events: Array<{ uid: string; start: string; end: string; summary: string }>) => [
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Airbnb Inc//Hosting Calendar 1.0//EN',
  ...events.flatMap((e) => [
    'BEGIN:VEVENT', `UID:${e.uid}`, `DTSTART;VALUE=DATE:${e.start.replace(/-/g, '')}`, `DTEND;VALUE=DATE:${e.end.replace(/-/g, '')}`,
    `SUMMARY:${e.summary}`, 'END:VEVENT',
  ]),
  'END:VCALENDAR',
].join('\r\n');

run('calendar sync and reports (database)', () => {
  let e: E2eApp;
  let owner: DataSource;
  const suffix = Math.random().toString(36).slice(2, 10);
  const vendors: string[] = [];
  const emails = { ownerA: `owner-a-${suffix}@ical.test`, ownerB: `owner-b-${suffix}@ical.test` };
  const tok: Record<string, string> = {};
  const feeds: Record<string, string | Error> = {};
  const fake = { fetch: async (url: string) => { const f = feeds[url]; if (f instanceof Error) throw f; if (f === undefined) throw new Error('not found'); return f; } };
  let propertyId: string;
  const rooms: Record<string, string> = {};
  let suaveBooking: { id: string; reference: string };
  let feedId: string;
  const url = `https://www.airbnb.com/calendar/ical/${suffix}.ics?s=0123456789abcdef`;
  const today = todayIn('Africa/Johannesburg');
  const d = (n: number) => addDays(today, n);
  const exportPath = (full: string) => full.slice(full.indexOf('/api/') + 4);

  beforeAll(async () => {
    owner = new DataSource({ type: 'postgres', url: process.env.DATABASE_URL });
    await owner.initialize();
    for (const [i, name] of ['A', 'B'].entries()) {
      const [{ id }] = await owner.query(`INSERT INTO vendors (name, slug) VALUES ($1, $2) RETURNING id`, [`iCal ${name} ${suffix}`, `ical-${name.toLowerCase()}-${suffix}`]);
      vendors.push(id);
      const [{ id: uid }] = await owner.query(`INSERT INTO users (name, email) VALUES ('iCal Test', $1) RETURNING id`, [Object.values(emails)[i]]);
      await owner.query(`INSERT INTO memberships (vendor_id, user_id, role) VALUES ($1, $2, 'vendor_owner')`, [id, uid]);
    }
    e = await bootE2eApp((b) => b.overrideProvider(IcalFetcher).useValue(fake));
    for (const [k, v] of Object.entries(emails)) tok[k] = await e.signIn(v);
    propertyId = (await e.call('POST', '/properties', { name: 'Sync Test House' }, tok.ownerA)).body.id;
    const roomTypeId = (await e.call('POST', '/room-types', {
      propertyId, name: 'Garden Suite', maxOccupancy: 2, bedConfiguration: [{ type: 'king', count: 1 }], amenities: [],
    }, tok.ownerA)).body.id;
    for (const name of ['Protea', 'Fynbos']) {
      const r = await e.call('POST', '/rooms', { roomTypeId, name }, tok.ownerA);
      expect(r.status).toBe(201);
      rooms[name] = r.body.id;
    }
    const b = await e.call('POST', '/reservations', {
      roomId: rooms.Protea, checkIn: d(10), checkOut: d(13), adults: 2, guestName: 'Thandi Nkosi', guestEmail: `thandi-${suffix}@example.com`,
      status: 'confirmed', totalCents: 690_000,
    }, tok.ownerA);
    expect(b.status).toBe(201);
    suaveBooking = { id: b.body.id, reference: b.body.reference };
  }, 90_000);

  afterAll(async () => {
    await e?.close();
    if (owner?.isInitialized) {
      await owner.transaction(async (m) => {
        await m.query(`SET LOCAL session_replication_role = replica`);
        for (const t of ['ical_events', 'ical_feeds', 'payment_events', 'payments', 'ledger_entries', 'folio_postings', 'folios', 'accounts',
          'reservation_events', 'messages', 'conversations', 'message_templates', 'room_status_events', 'housekeeping_tasks', 'reservations',
          'guest_consents', 'guests', 'rate_prices', 'rate_plans', 'rooms', 'room_types', 'properties', 'memberships']) {
          await m.query(`DELETE FROM ${t} WHERE vendor_id = ANY($1)`, [vendors]);
        }
      });
      const l = Object.values(emails);
      await owner.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [l]);
      await owner.query(`DELETE FROM users WHERE email = ANY($1)`, [l]);
      await owner.query(`DELETE FROM vendors WHERE id = ANY($1)`, [vendors]);
      await owner.destroy();
    }
  });

  it('the new tables are forced under RLS and nothing can be deleted from them', async () => {
    for (const t of ['ical_feeds', 'ical_events']) {
      const [r] = await owner.query(
        `SELECT relrowsecurity AS on, relforcerowsecurity AS forced,
                has_table_privilege('suave_app', $1, 'SELECT') AS sel, has_table_privilege('suave_app', $1, 'DELETE') AS del
           FROM pg_class WHERE relname = $1`, [t]);
      expect([t, r]).toEqual([t, { on: true, forced: true, sel: true, del: false }]);
    }
  });

  it("a room's calendar is found by its token alone and names nobody", async () => {
    const o = await e.call('GET', `/ical?propertyId=${propertyId}`, undefined, tok.ownerA);
    expect(o.status).toBe(200);
    const protea = o.body.rooms.find((r: any) => r.id === rooms.Protea);
    const cal = await e.call('GET', exportPath(protea.exports.all));
    expect(cal.status).toBe(200);
    expect(cal.body).toContain('BEGIN:VCALENDAR');
    expect(cal.body).toContain(`DTSTART;VALUE=DATE:${d(10).replace(/-/g, '')}`);
    expect(cal.body).toContain('SUMMARY:Reserved');
    expect(cal.body).not.toContain('Thandi');
    expect((await e.call('GET', exportPath(protea.exports.all).replace(/[0-9a-f]{48}/, 'f'.repeat(48)))).status).toBe(404);
    expect((await e.call('GET', exportPath(protea.exports.all).replace('all.ics', 'everything.ics'))).status).toBe(404);
  });

  it('imports a booking, sees an echo of its own export, and refuses a clash as a conflict', async () => {
    feeds[url] = vcal([
      { uid: 'new@airbnb.com', start: d(20), end: d(23), summary: 'Reserved' },
      { uid: 'echo@airbnb.com', start: d(10), end: d(13), summary: 'Airbnb (Not available)' },
      { uid: 'clash@airbnb.com', start: d(12), end: d(15), summary: 'Reserved' },
      { uid: 'past@airbnb.com', start: d(-9), end: d(-6), summary: 'Reserved' },
    ]);
    const r = await e.call('POST', '/ical/feeds', { roomId: rooms.Protea, url }, tok.ownerA);
    expect(r.status).toBe(201);
    feedId = r.body.id;
    expect(r.body.sync).toMatchObject({ ok: true, events: 4, imported: 1, echoes: 1, conflicts: 1, skipped: 1 });

    const list = await e.call('GET', `/reservations?propertyId=${propertyId}&from=${d(0)}&to=${d(30)}`, undefined, tok.ownerA);
    const imported = list.body.filter((x: any) => x.source === 'airbnb');
    expect(imported).toHaveLength(1);
    expect(imported[0]).toMatchObject({ roomId: rooms.Protea, checkIn: d(20), checkOut: d(23), status: 'confirmed', guestName: 'Airbnb guest', totalCents: 0 });

    const o = await e.call('GET', `/ical?propertyId=${propertyId}`, undefined, tok.ownerA);
    expect(o.body.feeds[0]).toMatchObject({ source: 'airbnb', lastStatus: 'ok', booked: 1, conflicts: 1, echoes: 1 });
    expect(o.body.feeds[0].url).not.toContain('0123456789abcdef');
    expect(o.body.conflicts).toHaveLength(1);
    expect(o.body.conflicts[0]).toMatchObject({ checkIn: d(12), checkOut: d(15), withReference: suaveBooking.reference });

    // Syncing again changes nothing.
    const again = await e.call('POST', `/ical/feeds/${feedId}/sync`, undefined, tok.ownerA);
    expect(again.body).toMatchObject({ ok: true, imported: 0, unchanged: 1, echoes: 1, conflicts: 1 });
  });

  it("the Airbnb calendar leaves out Airbnb's own booking; the general one carries it", async () => {
    const o = await e.call('GET', `/ical?propertyId=${propertyId}`, undefined, tok.ownerA);
    const protea = o.body.rooms.find((r: any) => r.id === rooms.Protea);
    const airbnb = (await e.call('GET', exportPath(protea.exports.airbnb))).body as string;
    const all = (await e.call('GET', exportPath(protea.exports.all))).body as string;
    expect(airbnb).not.toContain(`DTSTART;VALUE=DATE:${d(20).replace(/-/g, '')}`);
    expect(all).toContain(`DTSTART;VALUE=DATE:${d(20).replace(/-/g, '')}`);
  });

  it('a conflict can be dismissed and stays dismissed', async () => {
    const o = await e.call('GET', `/ical?propertyId=${propertyId}`, undefined, tok.ownerA);
    const dis = await e.call('POST', `/ical/events/${o.body.conflicts[0].id}/dismiss`, undefined, tok.ownerA);
    expect(dis.status).toBe(200);
    const s = await e.call('POST', `/ical/feeds/${feedId}/sync`, undefined, tok.ownerA);
    expect(s.body.conflicts).toBe(0);
    expect((await e.call('GET', `/ical?propertyId=${propertyId}`, undefined, tok.ownerA)).body.conflicts).toHaveLength(0);
  });

  it('an error page changes nothing', async () => {
    feeds[url] = '<html>Sign in</html>';
    const s = await e.call('POST', `/ical/feeds/${feedId}/sync`, undefined, tok.ownerA);
    expect(s.body).toMatchObject({ ok: false, error: expect.stringMatching(/did not return a calendar/) });
    const list = await e.call('GET', `/reservations?propertyId=${propertyId}&from=${d(0)}&to=${d(30)}`, undefined, tok.ownerA);
    expect(list.body.filter((x: any) => x.source === 'airbnb')).toHaveLength(1);
    feeds[url] = new Error('connect ECONNREFUSED');
    expect((await e.call('POST', `/ical/feeds/${feedId}/sync`, undefined, tok.ownerA)).body).toMatchObject({ ok: false, error: 'connect ECONNREFUSED' });
  });

  it("follows the channel's date change, refuses one onto taken nights, and cancels when the channel drops it", async () => {
    feeds[url] = vcal([{ uid: 'new@airbnb.com', start: d(21), end: d(24), summary: 'Reserved' }]);
    expect((await e.call('POST', `/ical/feeds/${feedId}/sync`, undefined, tok.ownerA)).body).toMatchObject({ ok: true, moved: 1 });
    const list = async () => (await e.call('GET', `/reservations?propertyId=${propertyId}&from=${d(0)}&to=${d(40)}&includeCancelled=true`, undefined, tok.ownerA))
      .body.filter((x: any) => x.source === 'airbnb');
    expect((await list())[0]).toMatchObject({ checkIn: d(21), checkOut: d(24), status: 'confirmed' });

    feeds[url] = vcal([{ uid: 'new@airbnb.com', start: d(11), end: d(14), summary: 'Reserved' }]);
    expect((await e.call('POST', `/ical/feeds/${feedId}/sync`, undefined, tok.ownerA)).body).toMatchObject({ ok: true, conflicts: 1, moved: 0 });
    expect((await list())[0]).toMatchObject({ checkIn: d(21), checkOut: d(24), status: 'confirmed' });

    feeds[url] = vcal([]);
    expect((await e.call('POST', `/ical/feeds/${feedId}/sync`, undefined, tok.ownerA)).body).toMatchObject({ ok: true, cancelled: 1 });
    expect((await list())[0]).toMatchObject({ status: 'cancelled' });
  });

  it('another vendor sees and touches none of it', async () => {
    expect((await e.call('GET', `/ical?propertyId=${propertyId}`, undefined, tok.ownerB)).status).toBe(404);
    expect((await e.call('PATCH', `/ical/feeds/${feedId}`, { enabled: false }, tok.ownerB)).status).toBe(404);
    expect((await e.call('POST', `/ical/feeds/${feedId}/sync`, undefined, tok.ownerB)).status).toBe(404);
    expect((await e.call('POST', '/ical/feeds', { roomId: rooms.Fynbos, url: `${url}&b=1` }, tok.ownerB)).status).toBe(404);
    expect((await e.call('POST', `/ical/rooms/${rooms.Fynbos}/rotate`, undefined, tok.ownerB)).status).toBe(404);
    expect((await e.call('GET', `/reports/performance?propertyId=${propertyId}&from=${d(0)}&to=${d(30)}`, undefined, tok.ownerB)).status).toBe(404);
    expect((await e.call('GET', '/ical?propertyId=' + propertyId)).status).toBe(401);
  });

  it('rotating a token closes the old address', async () => {
    const before = (await e.call('GET', `/ical?propertyId=${propertyId}`, undefined, tok.ownerA)).body.rooms.find((r: any) => r.id === rooms.Fynbos);
    const r = await e.call('POST', `/ical/rooms/${rooms.Fynbos}/rotate`, undefined, tok.ownerA);
    expect(r.status).toBe(200);
    expect((await e.call('GET', exportPath(before.exports.all))).status).toBe(404);
    expect((await e.call('GET', exportPath(r.body.exports.all))).status).toBe(200);
  });

  it('reports the nights and revenue sold', async () => {
    const p = await e.call('GET', `/reports/performance?propertyId=${propertyId}&from=${d(10)}&to=${d(13)}`, undefined, tok.ownerA);
    expect(p.status).toBe(200);
    // Two rooms for three nights, Thandi in one of them at R6 900 incl. VAT = R6 000 ex VAT.
    expect(p.body.totals).toMatchObject({ availableNights: 6, soldNights: 3, revenueCents: 600_000, adrCents: 200_000, occupancyBps: 5000 });
    expect(p.body.bySource).toEqual([{ source: 'direct', stays: 1, nights: 3, revenueCents: 600_000 }]);
    const pace = await e.call('GET', `/reports/pace?propertyId=${propertyId}&from=${d(10)}&to=${d(13)}&lead=30`, undefined, tok.ownerA);
    expect(pace.status).toBe(200);
    expect(pace.body.onBooks).toMatchObject({ roomNights: 3, revenueCents: 600_000, lastYearRoomNights: 0 });
    expect((await e.call('GET', `/reports/performance?propertyId=${propertyId}&from=${d(13)}&to=${d(10)}`, undefined, tok.ownerA)).status).toBe(400);
  });
});
