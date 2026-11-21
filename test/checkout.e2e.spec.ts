import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { bootE2eApp, E2eApp } from './support/e2e-app';
import { addDays } from '../src/modules/rates/quote.engine';
import { todayIn } from '../src/modules/rates/rates.service';

/**
 * Checkout over HTTP as suave_app: a guest who owes cannot leave (and the
 * refusal leaves nothing behind), paying and returning the deposit settles
 * the folio and issues one tax invoice, a settled folio takes no more
 * postings, reopening and changing it cancels the invoice with a credit note
 * and issues the next number, settling twice issues nothing new, invoices
 * cannot be edited, receipts and emails work, and another vendor sees none
 * of it.
 */
const run = process.env.DB_AVAILABLE === '1' ? describe : describe.skip;

run('checkout, invoices and receipts (database)', () => {
  let e: E2eApp;
  let owner: DataSource;
  const suffix = Math.random().toString(36).slice(2, 10);
  const vendors: string[] = [];
  const emails = {
    ownerA: `owner-a-${suffix}@checkout.test`,
    deskA: `desk-a-${suffix}@checkout.test`,
    houseA: `house-a-${suffix}@checkout.test`,
    ownerB: `owner-b-${suffix}@checkout.test`,
  };
  const tok: Record<string, string> = {};
  let propertyId: string;
  let roomTypeId: string;
  let roomId: string;
  let inHouse: string;
  let owing: string;
  const today = todayIn('Africa/Johannesburg');
  const d = (n: number) => addDays(today, n);

  const stay = async (o: { inn: string; out: string; total: number; ref: string; email?: string }) => {
    const [{ id }] = await owner.query(
      `INSERT INTO reservations (vendor_id, property_id, room_id, room_type_id, reference, status, check_in, check_out,
                                 adults, guest_name, guest_email, total_cents, checked_in_at)
       VALUES ($1, $2, $3, $4, $5, 'checked_in', $6, $7, 2, 'Thandi Mokoena', $8, $9, now()) RETURNING id`,
      [vendors[0], propertyId, roomId, roomTypeId, o.ref, o.inn, o.out, o.email ?? null, o.total],
    );
    return id as string;
  };

  beforeAll(async () => {
    owner = new DataSource({ type: 'postgres', url: process.env.DATABASE_URL });
    await owner.initialize();
    for (const name of ['A', 'B']) {
      const [{ id }] = await owner.query(`INSERT INTO vendors (name, slug) VALUES ($1, $2) RETURNING id`, [
        `Checkout ${name} ${suffix}`, `checkout-${name.toLowerCase()}-${suffix}`,
      ]);
      vendors.push(id);
    }
    const member = async (vendorId: string, email: string, role: string) => {
      const [{ id }] = await owner.query(`INSERT INTO users (name, email) VALUES ('Checkout Test', $1) RETURNING id`, [email]);
      await owner.query(`INSERT INTO memberships (vendor_id, user_id, role) VALUES ($1, $2, $3)`, [vendorId, id, role]);
    };
    await member(vendors[0], emails.ownerA, 'vendor_owner');
    await member(vendors[0], emails.deskA, 'front_desk');
    await member(vendors[0], emails.houseA, 'housekeeping');
    await member(vendors[1], emails.ownerB, 'vendor_owner');
    e = await bootE2eApp();
    for (const [k, v] of Object.entries(emails)) tok[k] = await e.signIn(v);

    propertyId = (await e.call('POST', '/properties', { name: 'Kloof Checkout House' }, tok.ownerA)).body.id;
    const set = await e.call('PATCH', `/properties/${propertyId}`, {
      tourismLevyBps: 100, legalName: 'Kloof Checkout (Pty) Ltd', vatNumber: '412 345 6789', invoicePrefix: 'kc',
      address: { line1: '12 Kloof Road', city: 'Cape Town', postalCode: '8001' }, email: 'stay@checkout.test',
    }, tok.ownerA);
    expect(set.status).toBe(200);
    expect(set.body).toMatchObject({ vatNumber: '4123456789', invoicePrefix: 'KC' });
    expect((await e.call('PATCH', `/properties/${propertyId}`, { vatNumber: '123' }, tok.ownerA)).status).toBe(400);
    roomTypeId = (await e.call('POST', '/room-types', {
      propertyId, name: 'Garden Room', maxOccupancy: 2, bedConfiguration: [{ type: 'queen', count: 1 }],
    }, tok.ownerA)).body.id;
    roomId = (await e.call('POST', '/rooms', { roomTypeId, name: 'Protea' }, tok.ownerA)).body.id;
    // Two nights, leaving today: both slept.
    inHouse = await stay({ inn: d(-2), out: d(0), total: 404_000, ref: `KC-${suffix.slice(0, 5).toUpperCase()}`, email: `guest-${suffix}@checkout.test` });
    // Leaving a night early, for the owner's open-balance case.
    owing = await stay({ inn: d(-1), out: d(1), total: 202_000, ref: `KO-${suffix.slice(0, 5).toUpperCase()}` });
  }, 60_000);

  afterAll(async () => {
    await e?.close();
    if (owner?.isInitialized) {
      await owner.transaction(async (m) => {
        await m.query(`SET LOCAL session_replication_role = replica`);
        for (const t of ['document_deliveries', 'invoices', 'invoice_sequences', 'ledger_entries', 'folio_postings', 'folios', 'accounts',
          'payment_events', 'payments', 'reservation_events', 'reservations', 'guests', 'rooms', 'room_types', 'properties', 'memberships']) {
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

  const folio = async (id = inHouse) => (await e.call('GET', `/reservations/${id}/folio`, undefined, tok.deskA)).body;
  const balanced = async (id = inHouse) => {
    const f = await folio(id);
    expect(f.reconciled).toBe(true);
    expect((await e.call('GET', '/ledger/trial-balance', undefined, tok.ownerA)).body.balanced).toBe(true);
    return f;
  };

  it('previews what checking out will charge', async () => {
    await e.call('POST', `/reservations/${inHouse}/folio/deposits`, { action: 'hold', amountCents: 150_000, method: 'card' }, tok.deskA);
    const p = await e.call('GET', `/reservations/${inHouse}/checkout`, undefined, tok.deskA);
    expect(p.status).toBe(200);
    expect(p.body).toMatchObject({
      canCheckOut: true, nightsToCharge: 2, nightsToChargeCents: 404_000, balanceCents: 404_000, depositHeldCents: 150_000,
      earlyNights: 0, vatRegistered: true, guestEmail: `guest-${suffix}@checkout.test`,
    });
  });

  it('refuses a guest who still owes, and leaves nothing behind', async () => {
    const res = await e.call('POST', `/reservations/${inHouse}/checkout`, {}, tok.deskA);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('still owes R4040.00');
    const f = await balanced();
    expect(f.reservation.status).toBe('checked_in');
    expect(f.postings.filter((p: any) => p.kind === 'room_night')).toHaveLength(0);
    // Only an owner or manager may let a guest leave owing.
    expect((await e.call('POST', `/reservations/${inHouse}/checkout`, { leaveBalanceOpen: true }, tok.deskA)).status).toBe(403);
    expect((await e.call('POST', `/reservations/${inHouse}/checkout`, {}, tok.houseA)).status).toBe(403);
  });

  it('checks out with payment and the deposit returned: departed, settled, one tax invoice, emailed', async () => {
    const res = await e.call('POST', `/reservations/${inHouse}/checkout`, {
      payment: { amountCents: 404_000, method: 'card', reference: 'Speedpoint 0091' },
      deposit: { action: 'return', amountCents: 150_000, method: 'card' },
    }, tok.deskA);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ settled: true, problems: [], creditNote: null });
    expect(res.body.invoice).toMatchObject({ kind: 'invoice', title: 'Tax invoice', number: 'KC-INV-00001', totalCents: 404_000 });
    expect(res.body.emailed).toMatchObject({ to: `guest-${suffix}@checkout.test`, accepted: true });
    const f = await balanced();
    expect(f.folio.status).toBe('settled');
    expect(f.reservation.status).toBe('checked_out');
    expect(f.totals).toMatchObject({ chargesCents: 404_000, balanceCents: 0, depositHeldCents: 0 });

    const inv = await e.call('GET', `/invoices/${res.body.invoice.id}`, undefined, tok.deskA);
    expect(inv.status).toBe(200);
    expect(inv.body.document.totals.totalCents).toBe(404_000);
    expect(inv.body.document.totals.exclCents + inv.body.document.totals.vatCents + inv.body.document.totals.levyCents).toBe(404_000);
    expect(inv.body.document.supplier).toMatchObject({ legalName: 'Kloof Checkout (Pty) Ltd', vatNumber: '4123456789' });
    expect(inv.body.html).toContain('KC-INV-00001');
    expect(inv.body.html).toContain('Thandi Mokoena');
  });

  it('a settled folio takes no more charges or payments from the desk', async () => {
    const res = await e.call('POST', `/reservations/${inHouse}/folio/charges`, { kind: 'extra', description: 'Minibar', amountCents: 9_000 }, tok.deskA);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('settled');
    expect((await e.call('POST', `/reservations/${inHouse}/folio/reopen`, { reason: 'Minibar' }, tok.deskA)).status).toBe(403);
  });

  it('settling again issues nothing new', async () => {
    const again = await e.call('POST', `/reservations/${inHouse}/folio/settle`, {}, tok.deskA);
    expect(again.status).toBe(201);
    expect(again.body.invoice.number).toBe('KC-INV-00001');
    expect(again.body.emailed).toBeNull();
  });

  it('reopened and changed, it cancels the invoice with a credit note and takes the next number', async () => {
    expect((await e.call('POST', `/reservations/${inHouse}/folio/reopen`, { reason: 'Minibar found at turndown' }, tok.ownerA)).status).toBe(201);
    expect((await e.call('POST', `/reservations/${inHouse}/folio/charges`, { kind: 'extra', description: 'Minibar', amountCents: 9_000 }, tok.deskA)).status).toBe(201);
    const early = await e.call('POST', `/reservations/${inHouse}/folio/settle`, {}, tok.deskA);
    expect(early.status).toBe(400);
    expect(JSON.stringify(early.body)).toContain('still owes');
    await e.call('POST', `/reservations/${inHouse}/folio/payments`, { amountCents: 9_000, method: 'cash' }, tok.deskA);
    const res = await e.call('POST', `/reservations/${inHouse}/folio/settle`, {
      invoiceTo: { name: 'Acme Travel (Pty) Ltd', address: '1 Long Street\nCape Town 8001', vatNumber: '4987654321' }, email: false,
    }, tok.deskA);
    expect(res.status).toBe(201);
    expect(res.body.creditNote).toMatchObject({ kind: 'credit_note', number: 'KC-CN-00001', creditsNumber: 'KC-INV-00001', totalCents: 404_000 });
    expect(res.body.invoice).toMatchObject({ number: 'KC-INV-00002', totalCents: 413_000, recipient: 'Acme Travel (Pty) Ltd' });
    expect(res.body.emailed).toBeNull();
    const list = (await e.call('GET', `/reservations/${inHouse}/invoices`, undefined, tok.deskA)).body;
    expect(list.map((i: any) => [i.number, i.cancelled])).toEqual([['KC-INV-00001', true], ['KC-CN-00001', false], ['KC-INV-00002', false]]);
    expect(list[0].deliveries).toHaveLength(1);
    await balanced();
  });

  it('an issued invoice cannot be edited or deleted, even by the owner role', async () => {
    const [row] = await owner.query(`SELECT id FROM invoices WHERE vendor_id = $1 LIMIT 1`, [vendors[0]]);
    await expect(owner.query(`UPDATE invoices SET number = 'X' WHERE id = $1`, [row.id])).rejects.toThrow(/INVOICE_IMMUTABLE/);
    await expect(owner.query(`DELETE FROM invoices WHERE id = $1`, [row.id])).rejects.toThrow(/INVOICE_IMMUTABLE/);
  });

  it('prints and emails a receipt for each payment', async () => {
    const f = await folio();
    const card = f.postings.find((p: any) => p.kind === 'payment' && p.method === 'card');
    const r = await e.call('GET', `/folio-postings/${card.id}/receipt`, undefined, tok.deskA);
    expect(r.status).toBe(200);
    expect(r.body.receipt).toMatchObject({ title: 'Receipt', number: `KC-${suffix.slice(0, 5).toUpperCase()}-R2`, amountCents: 404_000 });
    expect(r.body.html).toContain('Speedpoint 0091');
    const sent = await e.call('POST', `/folio-postings/${card.id}/receipt/email`, {}, tok.deskA);
    expect(sent.status).toBe(201);
    expect(sent.body.accepted).toBe(true);
    const night = f.postings.find((p: any) => p.kind === 'room_night');
    expect((await e.call('GET', `/folio-postings/${night.id}/receipt`, undefined, tok.deskA)).status).toBe(400);
  });

  it('an owner may let a guest leave owing; the folio stays open with the balance on it', async () => {
    const res = await e.call('POST', `/reservations/${owing}/checkout`, { leaveBalanceOpen: true }, tok.ownerA);
    expect(res.status).toBe(201);
    expect(res.body.settled).toBe(false);
    expect(res.body.problems[0]).toMatch(/still owes/);
    const f = await balanced(owing);
    expect(f.reservation.status).toBe('checked_out');
    expect(f.folio.status).toBe('open');
    // Leaving early still charges both booked nights.
    expect(f.postings.filter((p: any) => p.kind === 'room_night')).toHaveLength(2);
    expect(f.totals.balanceCents).toBe(202_000);
    // Paid later by EFT, then settled: the property's second invoice number.
    await e.call('POST', `/reservations/${owing}/folio/payments`, { amountCents: 202_000, method: 'eft' }, tok.deskA);
    const s = await e.call('POST', `/reservations/${owing}/folio/settle`, {}, tok.deskA);
    expect(s.status).toBe(201);
    expect(s.body.invoice.number).toBe('KC-INV-00003');
  });

  it('another vendor and housekeeping reach none of it', async () => {
    const [inv] = await owner.query(`SELECT id FROM invoices WHERE vendor_id = $1 LIMIT 1`, [vendors[0]]);
    expect((await e.call('GET', `/invoices/${inv.id}`, undefined, tok.ownerB)).status).toBe(404);
    expect((await e.call('GET', `/reservations/${inHouse}/invoices`, undefined, tok.ownerB)).status).toBe(404);
    expect((await e.call('GET', `/reservations/${inHouse}/checkout`, undefined, tok.ownerB)).status).toBe(404);
    expect((await e.call('GET', `/invoices/${inv.id}`, undefined, tok.houseA)).status).toBe(403);
    const [seen] = await owner.query(`SELECT count(*)::int AS n FROM invoices WHERE vendor_id = $1`, [vendors[1]]);
    expect(seen.n).toBe(0);
  });
});
