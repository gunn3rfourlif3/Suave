import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { bootE2eApp, E2eApp } from './support/e2e-app';
import { addDays } from '../src/modules/rates/quote.engine';
import { todayIn } from '../src/modules/rates/rates.service';
import { computeSignature } from '../src/common/webhooks/signature';
import { PaymentReleaseProcessor } from '../src/modules/payments/payment-release.processor';

/**
 * Card payments over HTTP as suave_app, through the dev gateway: links asked
 * for as a booking is made, the guest's page with no session, a decline and a
 * retry, a sale reaching the folio once however often its result arrives,
 * holds that post nothing until captured, refunds bounded by the folio's
 * credit, holds released when a booking is cancelled or lapses, webhooks that
 * must be signed and are applied once, and a second vendor that can reach
 * none of it. After every money step the folio reconciles and the books
 * balance.
 */
const run = process.env.DB_AVAILABLE === '1' ? describe : describe.skip;
const SECRET = 'payments-e2e-secret';

run('card payments (database)', () => {
  let e: E2eApp;
  let owner: DataSource;
  const suffix = Math.random().toString(36).slice(2, 10);
  const vendors: string[] = [];
  const emails = { ownerA: `owner-a-${suffix}@pay.test`, deskA: `desk-a-${suffix}@pay.test`, ownerB: `owner-b-${suffix}@pay.test` };
  const tok: Record<string, string> = {};
  let propertyId: string;
  const roomIds: string[] = [];
  const today = todayIn('Africa/Johannesburg');
  const d = (n: number) => addDays(today, n);

  const tokenOf = (payUrl: string) => payUrl.split('/').pop()!;
  const list = async (id: string, token = tok.deskA) => {
    const res = await e.call('GET', `/reservations/${id}/payments`, undefined, token);
    expect(res.status).toBe(200);
    return res.body;
  };
  const balanced = async (id: string) => {
    const f = await e.call('GET', `/reservations/${id}/folio`, undefined, tok.ownerA);
    expect(f.status).toBe(200);
    expect(f.body.reconciled).toBe(true);
    const tb = await e.call('GET', '/ledger/trial-balance', undefined, tok.ownerA);
    expect(tb.body.balanced).toBe(true);
    return f.body;
  };
  const book = async (o: { room: number; inn: number; out: number; total: number; status?: string; payments?: string[] }) => {
    const res = await e.call('POST', '/reservations', {
      roomId: roomIds[o.room], checkIn: d(o.inn), checkOut: d(o.out), adults: 2, guestName: 'Naledi Mokoena',
      guestEmail: `naledi-${suffix}@example.com`, totalCents: o.total, status: o.status ?? 'confirmed', payments: o.payments,
    }, tok.ownerA);
    expect(res.status).toBe(201);
    return res.body.id as string;
  };
  const signed = (body: object) => {
    const raw = JSON.stringify(body);
    return { raw, headers: { 'x-suave-signature': computeSignature(raw, SECRET) } };
  };

  beforeAll(async () => {
    process.env.DEV_PAYMENTS_WEBHOOK_SECRET = SECRET;
    process.env.PAYMENT_PROVIDER = 'dev';
    owner = new DataSource({ type: 'postgres', url: process.env.DATABASE_URL });
    await owner.initialize();
    for (const name of ['A', 'B']) {
      const [{ id }] = await owner.query(`INSERT INTO vendors (name, slug) VALUES ($1, $2) RETURNING id`, [`Pay ${name} ${suffix}`, `pay-${name.toLowerCase()}-${suffix}`]);
      vendors.push(id);
    }
    const member = async (vendorId: string, email: string, role: string) => {
      const [{ id }] = await owner.query(`INSERT INTO users (name, email) VALUES ('Pay Test', $1) RETURNING id`, [email]);
      await owner.query(`INSERT INTO memberships (vendor_id, user_id, role) VALUES ($1, $2, $3)`, [vendorId, id, role]);
    };
    await member(vendors[0], emails.ownerA, 'vendor_owner');
    await member(vendors[0], emails.deskA, 'front_desk');
    await member(vendors[1], emails.ownerB, 'vendor_owner');
    e = await bootE2eApp();
    for (const [k, v] of Object.entries(emails)) tok[k] = await e.signIn(v);

    propertyId = (await e.call('POST', '/properties', { name: 'Payment Test House' }, tok.ownerA)).body.id;
    const roomTypeId = (await e.call('POST', '/room-types', {
      propertyId, name: 'Garden Room', maxOccupancy: 2, bedConfiguration: [{ type: 'queen', count: 1 }],
    }, tok.ownerA)).body.id;
    for (const name of ['Protea', 'Fynbos', 'Erica']) {
      roomIds.push((await e.call('POST', '/rooms', { roomTypeId, name }, tok.ownerA)).body.id);
    }
  }, 60_000);

  afterAll(async () => {
    await e?.close();
    if (owner?.isInitialized) {
      // Ledger, folio postings and payment events refuse DELETE by trigger; these
      // are throwaway vendors, so triggers are off for this transaction only.
      await owner.transaction(async (m) => {
        await m.query(`SET LOCAL session_replication_role = replica`);
        for (const t of ['payment_events', 'payments', 'ledger_entries', 'folio_postings', 'folios', 'accounts', 'reservation_events',
          'reservations', 'guests', 'rooms', 'room_types', 'properties', 'memberships']) {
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

  let stayA: string;

  it('the property sets its deposit share and damage hold', async () => {
    const res = await e.call('PATCH', `/properties/${propertyId}`, { depositBps: 5000, damageHoldCents: 150_000 }, tok.ownerA);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ depositBps: 5000, damageHoldCents: 150_000 });
  });

  it('a booking asks for a deposit and a damage hold as it is made', async () => {
    stayA = await book({ room: 0, inn: 10, out: 13, total: 450_000, payments: ['deposit', 'damage_hold'] });
    const v = await list(stayA);
    expect(v.provider).toBe('dev');
    expect(v.payments.map((p: any) => [p.purpose, p.intent, p.status, p.amountCents])).toEqual([
      ['deposit', 'sale', 'pending', 225_000], ['damage_hold', 'authorization', 'pending', 150_000],
    ]);
    expect(v.payments.every((p: any) => /\/pay\/[A-Za-z0-9_-]{43}$/.test(p.payUrl))).toBe(true);
    // Nothing has moved, so the folio has nothing on it.
    const f = await balanced(stayA);
    expect(f.postings).toEqual([]);
  });

  it('one live request of each kind per stay', async () => {
    const res = await e.call('POST', `/reservations/${stayA}/payments`, { purpose: 'deposit' }, tok.deskA);
    expect(res.status).toBe(409);
  });

  it('an enquiry takes no payments, and the booking is not half-saved', async () => {
    const res = await e.call('POST', '/reservations', {
      roomId: roomIds[1], checkIn: d(30), checkOut: d(31), adults: 1, guestName: 'Enquiry', totalCents: 10_000, status: 'enquiry', payments: ['deposit'],
    }, tok.ownerA);
    expect(res.status).toBe(400);
    const [{ n }] = await owner.query(`SELECT count(*)::int AS n FROM reservations WHERE vendor_id = $1 AND guest_name = 'Enquiry'`, [vendors[0]]);
    expect(n).toBe(0);
  });

  it("the guest's page needs no session and shows only this payment", async () => {
    const dep = (await list(stayA)).payments[0];
    const res = await e.call('GET', `/pay/${tokenOf(dep.payUrl)}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ property: 'Payment Test House', purpose: 'deposit', amountCents: 225_000, status: 'pending', payable: true });
    expect(res.body.checkout).toMatchObject({ dev: true });
    expect(res.body).not.toHaveProperty('payUrl');
    expect((await e.call('GET', '/pay/not-a-real-token-but-long-enough-to-look-like-one')).status).toBe(404);
    expect((await e.call('GET', '/pay/short')).status).toBe(404);
  });

  it('a declined card leaves the link open to try again, and posts nothing', async () => {
    const dep = (await list(stayA)).payments[0];
    const t = tokenOf(dep.payUrl);
    await e.call('GET', `/pay/${t}`);
    const no = await e.call('POST', `/pay/${t}/dev`, { approve: false });
    expect(no.status).toBe(200);
    expect(no.body).toMatchObject({ status: 'failed', payable: true });
    expect((await balanced(stayA)).postings).toEqual([]);
  });

  it('an approved deposit reaches the folio once, however often the result arrives', async () => {
    const dep = (await list(stayA)).payments[0];
    const t = tokenOf(dep.payUrl);
    await e.call('GET', `/pay/${t}`);
    const yes = await e.call('POST', `/pay/${t}/dev`, { approve: true });
    expect(yes.body).toMatchObject({ status: 'paid', payable: false });
    // The guest's browser comes back again, and the gateway's webhook arrives too.
    expect((await e.call('POST', `/pay/${t}/result`, {})).body.status).toBe('paid');
    const paid = (await list(stayA)).payments[0];
    const hook = signed({ eventId: paid.providerRef, paymentId: paid.id, operation: 'sale', status: 'succeeded', providerRef: paid.providerRef, amountCents: 225_000 });
    const w = await e.call('POST', '/webhooks/payments/dev', hook.raw, undefined, hook.headers);
    expect(w).toMatchObject({ status: 200, body: { received: true, applied: 0 } });
    const f = await balanced(stayA);
    expect(f.postings.map((p: any) => [p.kind, p.amountCents, p.method])).toEqual([['payment', 225_000, 'card']]);
    expect(f.totals.balanceCents).toBe(-225_000);
  });

  it('webhooks must be signed, and for this gateway', async () => {
    const hook = signed({ eventId: 'x', operation: 'sale', status: 'succeeded' });
    expect((await e.call('POST', '/webhooks/payments/dev', hook.raw, undefined, { 'x-suave-signature': 'forged' })).status).toBe(401);
    expect((await e.call('POST', '/webhooks/payments/dev', hook.raw)).status).toBe(401);
    expect((await e.call('POST', '/webhooks/payments/peach', hook.raw, undefined, hook.headers)).status).toBe(404);
    // Signed but not ours: acknowledged so the gateway stops retrying.
    const stranger = signed({ eventId: 'y', paymentId: '00000000-0000-4000-8000-000000000000', operation: 'sale', status: 'succeeded' });
    expect((await e.call('POST', '/webhooks/payments/dev', stranger.raw, undefined, stranger.headers)).body).toEqual({ received: true, applied: 0 });
  });

  it('a damage hold posts nothing until it is charged, and only an owner charges it', async () => {
    const hold = (await list(stayA)).payments[1];
    const t = tokenOf(hold.payUrl);
    await e.call('GET', `/pay/${t}`);
    expect((await e.call('POST', `/pay/${t}/dev`, { approve: true })).body.status).toBe('authorized');
    let f = await balanced(stayA);
    expect(f.totals.depositHeldCents).toBe(0);

    expect((await e.call('POST', `/payments/${hold.id}/capture`, { amountCents: 40_000, reason: 'Broken lamp' }, tok.deskA)).status).toBe(403);
    expect((await e.call('POST', `/payments/${hold.id}/capture`, { amountCents: 150_001, reason: 'Too much' }, tok.ownerA)).status).toBe(400);
    const cap = await e.call('POST', `/payments/${hold.id}/capture`, { amountCents: 40_000, reason: 'Broken lamp' }, tok.ownerA);
    expect(cap.status).toBe(201);
    expect(cap.body).toMatchObject({ status: 'captured', capturedCents: 40_000, outcome: 'succeeded' });
    f = await balanced(stayA);
    expect(f.totals.depositHeldCents).toBe(40_000);
    expect(f.totals.balanceCents).toBe(-225_000);

    // Part goes back to the card: out of the deposit, not the guest's credit.
    const back = await e.call('POST', `/payments/${hold.id}/refund`, { amountCents: 10_000, reason: 'Lamp repaired for less' }, tok.ownerA);
    expect(back.body).toMatchObject({ refundedCents: 10_000, refundableCents: 30_000 });
    f = await balanced(stayA);
    expect(f.totals.depositHeldCents).toBe(30_000);
    expect(f.totals.balanceCents).toBe(-225_000);
  });

  it('refunds stop at what the card paid and what the folio has in credit; the desk cannot refund', async () => {
    const dep = (await list(stayA)).payments[0];
    expect((await e.call('POST', `/payments/${dep.id}/refund`, { amountCents: 1000, reason: 'x' }, tok.deskA)).status).toBe(403);
    expect((await e.call('POST', `/payments/${dep.id}/refund`, { amountCents: 225_001, reason: 'x' }, tok.ownerA)).status).toBe(400);
    // An extra eats into the credit: R200 of it is now owed against the deposit.
    await e.call('POST', `/reservations/${stayA}/folio/charges`, { kind: 'extra', description: 'Wine', amountCents: 20_000 }, tok.deskA);
    const over = await e.call('POST', `/payments/${dep.id}/refund`, { amountCents: 210_000, reason: 'Change of plans' }, tok.ownerA);
    expect(over.status).toBe(400);
    expect(JSON.stringify(over.body)).toMatch(/R2050.00 is in credit/);
    const ok = await e.call('POST', `/payments/${dep.id}/refund`, { amountCents: 5_000, reason: 'Goodwill' }, tok.ownerA);
    expect(ok.body).toMatchObject({ outcome: 'succeeded', refundedCents: 5_000 });
    const f = await balanced(stayA);
    expect(f.totals.balanceCents).toBe(-225_000 + 20_000 + 5_000);
  });

  it('a declined refund is answered and recorded, not thrown away', async () => {
    const dep = (await list(stayA)).payments[0];
    // The dev gateway declines amounts ending in 51 cents.
    const res = await e.call('POST', `/payments/${dep.id}/refund`, { amountCents: 1_051, reason: 'Test decline' }, tok.ownerA);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ outcome: 'failed', refundedCents: 5_000 });
    const ev = (await list(stayA)).payments[0].events;
    expect(ev[ev.length - 1]).toMatchObject({ operation: 'refund', outcome: 'failed' });
  });

  it('a capture the gateway reports by webhook is applied once', async () => {
    const id = await book({ room: 1, inn: 15, out: 16, total: 120_000, payments: ['guarantee'] });
    const g = (await list(id)).payments[0];
    const t = tokenOf(g.payUrl);
    await e.call('GET', `/pay/${t}`);
    await e.call('POST', `/pay/${t}/dev`, { approve: true });
    const hook = signed({ eventId: 'cp-1', paymentId: g.id, operation: 'capture', status: 'succeeded', providerRef: 'cp-1', amountCents: 60_000 });
    expect((await e.call('POST', '/webhooks/payments/dev', hook.raw, undefined, hook.headers)).body.applied).toBe(1);
    expect((await e.call('POST', '/webhooks/payments/dev', hook.raw, undefined, hook.headers)).body.applied).toBe(0);
    expect((await list(id)).payments[0]).toMatchObject({ status: 'captured', capturedCents: 60_000 });
    const f = await balanced(id);
    expect(f.postings.map((p: any) => [p.kind, p.amountCents])).toEqual([['payment', 60_000]]);
  });

  it('cancelling releases card holds and closes links, unless the desk keeps the guarantee', async () => {
    const id = await book({ room: 2, inn: 20, out: 22, total: 300_000, payments: ['guarantee', 'deposit'] });
    const [g] = (await list(id)).payments;
    const t = tokenOf(g.payUrl);
    await e.call('GET', `/pay/${t}`);
    await e.call('POST', `/pay/${t}/dev`, { approve: true });
    const res = await e.call('POST', `/reservations/${id}/status`, { to: 'cancelled', reason: 'Guest changed plans' }, tok.deskA);
    expect(res.status).toBe(201);
    expect(res.body.warnings).toEqual([]);
    expect((await list(id)).payments.map((p: any) => [p.purpose, p.status])).toEqual([['guarantee', 'voided'], ['deposit', 'cancelled']]);
    // The guest's link now says so rather than taking money.
    expect((await e.call('GET', `/pay/${t}`)).body).toMatchObject({ status: 'voided', payable: false, checkout: null });

    const kept = await book({ room: 2, inn: 20, out: 22, total: 300_000, payments: ['guarantee'] });
    const k = (await list(kept)).payments[0];
    await e.call('GET', `/pay/${tokenOf(k.payUrl)}`);
    await e.call('POST', `/pay/${tokenOf(k.payUrl)}/dev`, { approve: true });
    await e.call('POST', `/reservations/${kept}/status`, { to: 'cancelled', reason: 'Late cancellation', releaseHolds: false }, tok.ownerA);
    expect((await list(kept)).payments[0].status).toBe('authorized');
  });

  it('the release job closes stale links and releases holds on bookings that lapsed', async () => {
    const lapsing = await book({ room: 0, inn: 40, out: 41, total: 90_000, status: 'hold', payments: ['guarantee'] });
    const g = (await list(lapsing)).payments[0];
    await e.call('GET', `/pay/${tokenOf(g.payUrl)}`);
    await e.call('POST', `/pay/${tokenOf(g.payUrl)}/dev`, { approve: true });
    const stale = await book({ room: 1, inn: 42, out: 43, total: 90_000, payments: ['deposit'] });
    await owner.query(`UPDATE reservations SET hold_expires_at = now() - interval '1 minute' WHERE id = $1`, [lapsing]);
    await owner.query(`UPDATE payments SET link_expires_at = now() - interval '1 minute' WHERE reservation_id = $1`, [stale]);
    await owner.query(`SELECT expire_holds()`);
    const out = await e.app.get(PaymentReleaseProcessor).run();
    expect(out.released).toBeGreaterThanOrEqual(1);
    expect((await list(lapsing)).payments[0].status).toBe('voided');
    expect((await list(stale)).payments[0].status).toBe('expired');
  });

  it('another vendor reaches none of it', async () => {
    const [p] = (await list(stayA)).payments;
    expect((await e.call('GET', `/reservations/${stayA}/payments`, undefined, tok.ownerB)).status).toBe(404);
    expect((await e.call('POST', `/payments/${p.id}/refund`, { amountCents: 100, reason: 'x' }, tok.ownerB)).status).toBe(404);
    expect((await e.call('POST', `/payments/${p.id}/cancel`, {}, tok.ownerB)).status).toBe(404);
  });

  it('payment events are append-only', async () => {
    await expect(owner.query(`UPDATE payment_events SET message = 'edited' WHERE vendor_id = $1`, [vendors[0]])).rejects.toThrow(/PAYMENT_EVENTS_IMMUTABLE/);
  });
});
