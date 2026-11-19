import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { bootE2eApp, E2eApp } from './support/e2e-app';
import { addDays } from '../src/modules/rates/quote.engine';
import { todayIn } from '../src/modules/rates/rates.service';
import { RevenueRecognitionProcessor } from '../src/modules/ledger/revenue-recognition.processor';
import { nightCharges } from '../src/modules/ledger/folio.engine';

/**
 * Folios over HTTP as suave_app: the night audit charging slept nights once,
 * payments as deferred revenue used up by nights, extras, refunds only from
 * credit, deposits beside the balance, reversals once, roles, a second vendor
 * that cannot reach any of it, and, after every step, a folio whose ledger
 * agrees with its postings and books that balance.
 */
const run = process.env.DB_AVAILABLE === '1' ? describe : describe.skip;

run('folios and the ledger (database)', () => {
  let e: E2eApp;
  let owner: DataSource;
  const suffix = Math.random().toString(36).slice(2, 10);
  const vendors: string[] = [];
  const emails = {
    ownerA: `owner-a-${suffix}@folio.test`,
    deskA: `desk-a-${suffix}@folio.test`,
    houseA: `house-a-${suffix}@folio.test`,
    ownerB: `owner-b-${suffix}@folio.test`,
  };
  const tok: Record<string, string> = {};
  let propertyId: string;
  let roomTypeId: string;
  let roomId: string;
  let inHouse: string;
  let future: string;
  const today = todayIn('Africa/Johannesburg');
  const d = (n: number) => addDays(today, n);

  /** A stay inserted directly: the API rightly refuses arrivals in the past. */
  const stay = async (o: { status: string; inn: string; out: string; total: number; ref: string }) => {
    const [{ id }] = await owner.query(
      `INSERT INTO reservations (vendor_id, property_id, room_id, room_type_id, reference, status, check_in, check_out,
                                 adults, guest_name, total_cents, checked_in_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 2, 'Lindiwe Dube', $9, CASE WHEN $6 = 'checked_in' THEN now() END) RETURNING id`,
      [vendors[0], propertyId, roomId, roomTypeId, o.ref, o.status, o.inn, o.out, o.total],
    );
    return id as string;
  };

  beforeAll(async () => {
    owner = new DataSource({ type: 'postgres', url: process.env.DATABASE_URL });
    await owner.initialize();
    for (const name of ['A', 'B']) {
      const [{ id }] = await owner.query(`INSERT INTO vendors (name, slug) VALUES ($1, $2) RETURNING id`, [
        `Folio ${name} ${suffix}`, `folio-${name.toLowerCase()}-${suffix}`,
      ]);
      vendors.push(id);
    }
    const member = async (vendorId: string, email: string, role: string) => {
      const [{ id }] = await owner.query(`INSERT INTO users (name, email) VALUES ('Folio Test', $1) RETURNING id`, [email]);
      await owner.query(`INSERT INTO memberships (vendor_id, user_id, role) VALUES ($1, $2, $3)`, [vendorId, id, role]);
    };
    await member(vendors[0], emails.ownerA, 'vendor_owner');
    await member(vendors[0], emails.deskA, 'front_desk');
    await member(vendors[0], emails.houseA, 'housekeeping');
    await member(vendors[1], emails.ownerB, 'vendor_owner');
    e = await bootE2eApp();
    for (const [k, v] of Object.entries(emails)) tok[k] = await e.signIn(v);

    propertyId = (await e.call('POST', '/properties', { name: 'Folio Test House' }, tok.ownerA)).body.id;
    await owner.query(`UPDATE properties SET tourism_levy_bps = 100 WHERE id = $1`, [propertyId]);
    roomTypeId = (await e.call('POST', '/room-types', {
      propertyId, name: 'Garden Room', maxOccupancy: 2, bedConfiguration: [{ type: 'queen', count: 1 }],
    }, tok.ownerA)).body.id;
    roomId = (await e.call('POST', '/rooms', { roomTypeId, name: 'Protea' }, tok.ownerA)).body.id;
    // Three nights, R3 030 in all with the levy, arrived two days ago: two nights slept.
    inHouse = await stay({ status: 'checked_in', inn: d(-2), out: d(1), total: 303_000, ref: `FT-${suffix.slice(0, 5).toUpperCase()}` });
    future = await stay({ status: 'confirmed', inn: d(20), out: d(22), total: 200_000, ref: `FU-${suffix.slice(0, 5).toUpperCase()}` });
  }, 60_000);

  afterAll(async () => {
    await e?.close();
    if (owner?.isInitialized) {
      // The ledger and folio postings refuse DELETE by trigger, by design. These
      // rows belong to throwaway vendors on a dev database, so the cleanup turns
      // triggers (and with them foreign keys) off for its own transaction only.
      await owner.transaction(async (m) => {
        await m.query(`SET LOCAL session_replication_role = replica`);
        for (const t of ['ledger_entries', 'folio_postings', 'folios', 'accounts', 'reservation_events', 'reservations',
          'guests', 'rooms', 'room_types', 'properties', 'memberships']) {
          await m.query(`DELETE FROM ${t} WHERE vendor_id = ANY($1)`, [vendors]);
        }
      });
      const list = Object.values(emails);
      await owner.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [list]);
      await owner.query(`DELETE FROM users WHERE email = ANY($1)`, [list]);
      await owner.query(`DELETE FROM vendors WHERE id = ANY($1)`, [vendors]);
      await owner.destroy();
    }
  });

  const folio = async (id = inHouse, token = tok.deskA) => {
    const res = await e.call('GET', `/reservations/${id}/folio`, undefined, token);
    expect(res.status).toBe(200);
    return res.body;
  };
  /** The two guarantees, checked after every step. */
  const balanced = async (id = inHouse) => {
    const f = await folio(id);
    expect(f.reconciled).toBe(true);
    const tb = await e.call('GET', '/ledger/trial-balance', undefined, tok.ownerA);
    expect(tb.status).toBe(200);
    expect(tb.body.balanced).toBe(true);
    return f;
  };

  it('a stay with nothing posted has an empty folio and its nights still to come', async () => {
    const f = await folio();
    expect(f.folio).toBeNull();
    expect(f.postings).toEqual([]);
    expect(f.nights.map((n: any) => [n.date, n.posted, n.due])).toEqual([[d(-2), false, true], [d(-1), false, true], [d(0), false, false]]);
    expect(f.toComeCents).toBe(303_000);
  });

  it('a payment ahead of the nights is held as deferred revenue', async () => {
    const res = await e.call('POST', `/reservations/${inHouse}/folio/payments`, { amountCents: 150_000, method: 'eft', reference: 'ABSA 4411' }, tok.deskA);
    expect(res.status).toBe(201);
    expect(res.body.totals).toMatchObject({ paymentsCents: 150_000, balanceCents: -150_000 });
    expect(res.body.ledger).toMatchObject({ receivable: 0, deferred: 150_000 });
    await balanced();
  });

  it('the night audit charges each slept night once, using up the prepayment', async () => {
    const job = e.app.get(RevenueRecognitionProcessor);
    const first = await job.run();
    expect(first.failed).toBe(0);
    let f = await balanced();
    const nights = f.postings.filter((p: any) => p.kind === 'room_night');
    const expected = nightCharges({ checkIn: d(-2), checkOut: d(1), totalCents: 303_000, quote: null, tourismLevyBps: 100 });
    expect(nights.map((p: any) => p.nightDate)).toEqual([d(-2), d(-1)]);
    expect(nights.map((p: any) => [p.amountCents, p.vatCents, p.levyCents]))
      .toEqual(expected.slice(0, 2).map((n) => [n.amountCents, n.vatCents, n.levyCents]));
    const charged = expected[0].amountCents + expected[1].amountCents;
    expect(f.totals.balanceCents).toBe(charged - 150_000);
    expect(f.ledger).toMatchObject({ receivable: charged - 150_000, deferred: 0 });
    // Again: nothing new.
    await job.run();
    const again = await e.call('POST', `/reservations/${inHouse}/folio/nights`, {}, tok.deskA);
    expect(again.status).toBe(201);
    expect(again.body.posted).toBe(0);
    f = await balanced();
    expect(f.postings.filter((p: any) => p.kind === 'room_night')).toHaveLength(2);
    // Revenue moved: accommodation income holds the two nights excluding VAT and levy.
    const tb = (await e.call('GET', '/ledger/trial-balance', undefined, tok.ownerA)).body;
    const acc = (code: string) => tb.accounts.find((a: any) => a.code === code).balanceCents;
    const two = expected.slice(0, 2);
    expect(acc('4000')).toBe(two.reduce((s, n) => s + n.amountCents - n.vatCents - n.levyCents, 0));
    expect(acc('2300')).toBe(two.reduce((s, n) => s + n.levyCents, 0));
    expect(acc('2100')).toBe(0);
  });

  it('extras go on the folio with VAT; the desk cannot refund or reverse', async () => {
    const res = await e.call('POST', `/reservations/${inHouse}/folio/charges`,
      { kind: 'extra', description: 'Hamilton Russell Chardonnay', amountCents: 85_000, quantity: 2 }, tok.deskA);
    expect(res.status).toBe(201);
    const wine = res.body.postings.find((p: any) => p.kind === 'extra');
    expect(wine).toMatchObject({ description: 'Hamilton Russell Chardonnay × 2', amountCents: 170_000, vatCents: 22_174, levyCents: 0 });
    await balanced();
    expect((await e.call('POST', `/reservations/${inHouse}/folio/refunds`, { amountCents: 1, method: 'eft', reason: 'x' }, tok.deskA)).status).toBe(403);
    expect((await e.call('POST', `/folio-postings/${wine.id}/reverse`, { reason: 'x' }, tok.deskA)).status).toBe(403);
    expect((await e.call('POST', `/reservations/${inHouse}/folio/deposits`, { action: 'forfeit', amountCents: 1, note: 'x' }, tok.deskA)).status).toBe(403);
    expect((await e.call('GET', '/ledger/trial-balance', undefined, tok.deskA)).status).toBe(403);
  });

  it('an owner reverses a posting once, and the folio follows', async () => {
    const before = await folio();
    const wine = before.postings.find((p: any) => p.kind === 'extra');
    const res = await e.call('POST', `/folio-postings/${wine.id}/reverse`, { reason: 'Corked' }, tok.ownerA);
    expect(res.status).toBe(201);
    expect(res.body.totals.balanceCents).toBe(before.totals.balanceCents - 170_000);
    expect(res.body.postings.find((p: any) => p.id === wine.id).reversed).toBe(true);
    const twice = await e.call('POST', `/folio-postings/${wine.id}/reverse`, { reason: 'Again' }, tok.ownerA);
    expect(twice.status).toBe(400);
    const rev = res.body.postings.find((p: any) => p.kind === 'reversal');
    expect((await e.call('POST', `/folio-postings/${rev.id}/reverse`, { reason: 'Undo' }, tok.ownerA)).status).toBe(400);
    await balanced();
  });

  it('refunds come only out of credit', async () => {
    const f = await folio();
    const owed = f.totals.balanceCents;
    expect(owed).toBeGreaterThan(0); // owes; nothing to refund
    expect((await e.call('POST', `/reservations/${inHouse}/folio/refunds`, { amountCents: 100, method: 'eft', reason: 'Goodwill' }, tok.ownerA)).status).toBe(400);
    await e.call('POST', `/reservations/${inHouse}/folio/payments`, { amountCents: owed + 48_000, method: 'card' }, tok.deskA);
    const over = await e.call('POST', `/reservations/${inHouse}/folio/refunds`, { amountCents: 48_001, method: 'card', reason: 'Overpaid' }, tok.ownerA);
    expect(over.status).toBe(400);
    const ok = await e.call('POST', `/reservations/${inHouse}/folio/refunds`, { amountCents: 48_000, method: 'card', reason: 'Overpaid' }, tok.ownerA);
    expect(ok.status).toBe(201);
    expect(ok.body.totals.balanceCents).toBe(0);
    expect(ok.body.ledger).toMatchObject({ receivable: 0, deferred: 0 });
    await balanced();
  });

  it('a damage deposit sits beside the balance, and only an owner keeps any of it', async () => {
    const held = await e.call('POST', `/reservations/${inHouse}/folio/deposits`, { action: 'hold', amountCents: 200_000, method: 'card' }, tok.deskA);
    expect(held.status).toBe(201);
    expect(held.body.totals).toMatchObject({ depositHeldCents: 200_000, balanceCents: 0 });
    const kept = await e.call('POST', `/reservations/${inHouse}/folio/deposits`, { action: 'forfeit', amountCents: 50_000, note: 'Broken lamp' }, tok.ownerA);
    expect(kept.status).toBe(201);
    expect((await e.call('POST', `/reservations/${inHouse}/folio/deposits`, { action: 'return', amountCents: 150_001 }, tok.deskA)).status).toBe(400);
    const back = await e.call('POST', `/reservations/${inHouse}/folio/deposits`, { action: 'return', amountCents: 150_000, method: 'card' }, tok.deskA);
    expect(back.status).toBe(201);
    expect(back.body.totals).toMatchObject({ depositHeldCents: 0, balanceCents: 0 });
    await balanced();
  });

  it('a future stay takes a deposit payment but no nights', async () => {
    const pay = await e.call('POST', `/reservations/${future}/folio/payments`, { amountCents: 100_000, method: 'eft' }, tok.deskA);
    expect(pay.status).toBe(201);
    const nights = await e.call('POST', `/reservations/${future}/folio/nights`, {}, tok.deskA);
    expect(nights.body.posted).toBe(0);
    expect(nights.body.toComeCents).toBe(200_000);
    await balanced(future);
  });

  it('commission is a cost to the operator, not to the guest', async () => {
    const res = await e.call('POST', `/reservations/${future}/folio/commission`, { amountCents: 30_000, note: 'Booking.com 15%' }, tok.ownerA);
    expect(res.status).toBe(201);
    expect(res.body.totals).toMatchObject({ commissionCents: 30_000, balanceCents: -100_000 });
    await balanced(future);
  });

  it('housekeeping sees no money, and another vendor sees nothing at all', async () => {
    expect((await e.call('GET', `/reservations/${inHouse}/folio`, undefined, tok.houseA)).status).toBe(403);
    expect((await e.call('GET', `/reservations/${inHouse}/folio`, undefined, tok.ownerB)).status).toBe(404);
    expect((await e.call('POST', `/reservations/${inHouse}/folio/payments`, { amountCents: 1, method: 'cash' }, tok.ownerB)).status).toBe(404);
    const tbB = (await e.call('GET', '/ledger/trial-balance', undefined, tok.ownerB)).body;
    expect(tbB.debitCents).toBe(0);
    expect(tbB.accounts).toHaveLength(9);
  });

  it('validation: whole positive cents and a known method', async () => {
    for (const body of [{ amountCents: 0, method: 'cash' }, { amountCents: 1.5, method: 'cash' }, { amountCents: 100, method: 'bitcoin' }]) {
      expect((await e.call('POST', `/reservations/${inHouse}/folio/payments`, body, tok.deskA)).status).toBe(400);
    }
  });
});
