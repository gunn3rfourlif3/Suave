import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { bootE2eApp, E2eApp } from './support/e2e-app';
import { addDays } from '../src/modules/rates/quote.engine';

/**
 * Rates and quotes over HTTP as suave_app: an owner sets up a policy, a plan,
 * a season and prices; the desk quotes but cannot change prices; housekeeping
 * does not see them; another vendor cannot reach any of it.
 */
const run = process.env.DB_AVAILABLE === '1' ? describe : describe.skip;

run('rates and quotes (database)', () => {
  let e: E2eApp;
  let owner: DataSource;
  const suffix = Math.random().toString(36).slice(2, 10);
  const vendors: string[] = [];
  const emails = {
    ownerA: `owner-a-${suffix}@rates.test`,
    deskA: `desk-a-${suffix}@rates.test`,
    houseA: `house-a-${suffix}@rates.test`,
    ownerB: `owner-b-${suffix}@rates.test`,
  };
  const tok: Record<string, string> = {};
  let propertyId: string;
  let roomTypeId: string;
  let policyId: string;
  let planId: string;
  let seasonId: string;
  // Far enough ahead that "arrival in the past" never trips, whatever day this runs.
  const arrive = addDays(new Date().toISOString().slice(0, 10), 60);

  beforeAll(async () => {
    owner = new DataSource({ type: 'postgres', url: process.env.DATABASE_URL });
    await owner.initialize();
    for (const name of ['A', 'B']) {
      const [{ id }] = await owner.query(`INSERT INTO vendors (name, slug) VALUES ($1, $2) RETURNING id`, [
        `Rates ${name} ${suffix}`, `rates-${name.toLowerCase()}-${suffix}`,
      ]);
      vendors.push(id);
    }
    const member = async (vendorId: string, email: string, role: string) => {
      const [{ id }] = await owner.query(`INSERT INTO users (name, email) VALUES ('Rates Test', $1) RETURNING id`, [email]);
      await owner.query(`INSERT INTO memberships (vendor_id, user_id, role) VALUES ($1, $2, $3)`, [vendorId, id, role]);
    };
    await member(vendors[0], emails.ownerA, 'vendor_owner');
    await member(vendors[0], emails.deskA, 'front_desk');
    await member(vendors[0], emails.houseA, 'housekeeping');
    await member(vendors[1], emails.ownerB, 'vendor_owner');
    e = await bootE2eApp();
    for (const [k, v] of Object.entries(emails)) tok[k] = await e.signIn(v);

    const p = await e.call('POST', '/properties', { name: 'Rates House' }, tok.ownerA);
    propertyId = p.body.id;
    await e.call('PATCH', `/properties/${propertyId}`, { tourismLevyBps: 100 }, tok.ownerA);
    const t = await e.call('POST', '/room-types', {
      propertyId, name: 'Suite', maxOccupancy: 3, maxAdults: 2, bedConfiguration: [{ type: 'king', count: 1 }, { type: 'sofa_bed', count: 1 }],
    }, tok.ownerA);
    roomTypeId = t.body.id;
  }, 60_000);

  afterAll(async () => {
    await e?.close();
    if (owner?.isInitialized) {
      for (const t of ['rate_prices', 'seasons', 'rate_plans', 'cancellation_policies', 'rooms', 'room_types', 'properties', 'memberships']) {
        await owner.query(`DELETE FROM ${t} WHERE vendor_id = ANY($1)`, [vendors]);
      }
      const list = Object.values(emails);
      await owner.query(`DELETE FROM otp_challenges WHERE destination = ANY($1)`, [list]);
      await owner.query(`DELETE FROM users WHERE email = ANY($1)`, [list]);
      await owner.query(`DELETE FROM vendors WHERE id = ANY($1)`, [vendors]);
      await owner.destroy();
    }
  });

  it('an owner creates a cancellation policy, refusing one whose charges fall as arrival nears', async () => {
    const bad = await e.call('POST', '/cancellation-policies', {
      propertyId, name: 'Odd', tiers: [{ daysBefore: 14, chargePercent: 100 }, { daysBefore: 2, chargePercent: 50 }],
    }, tok.ownerA);
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).toContain('Charges must rise');
    const ok = await e.call('POST', '/cancellation-policies', {
      propertyId, name: 'Flexible', tiers: [{ daysBefore: 2, chargePercent: 100 }, { daysBefore: 14, chargePercent: 50 }], noShowChargePercent: 100,
    }, tok.ownerA);
    expect(ok.status).toBe(201);
    expect(ok.body.tiers).toEqual([{ daysBefore: 14, chargePercent: 50 }, { daysBefore: 2, chargePercent: 100 }]);
    policyId = ok.body.id;
  });

  it('creates a rate plan with the policy, a season, and base and seasonal prices', async () => {
    const plan = await e.call('POST', '/rate-plans', {
      propertyId, name: 'Bed and breakfast', code: 'bb', mealPlan: 'bed_and_breakfast', cancellationPolicyId: policyId, minStay: 2,
    }, tok.ownerA);
    expect(plan.status).toBe(201);
    expect(plan.body).toMatchObject({ code: 'BB', minStay: 2, active: true, cancellationPolicyId: policyId });
    planId = plan.body.id;

    const season = await e.call('POST', '/seasons', {
      propertyId, name: 'Peak', startDate: addDays(arrive, 1), endDate: addDays(arrive, 1), priority: 5,
    }, tok.ownerA);
    expect(season.status).toBe(201);
    expect(season.body.startDate).toBe(addDays(arrive, 1));
    seasonId = season.body.id;

    const base = await e.call('PUT', '/rate-prices', { ratePlanId: planId, roomTypeId, nightlyCents: 300000, extraAdultCents: 80000, extraChildCents: 40000 }, tok.ownerA);
    expect(base.status).toBe(200);
    expect(base.body).toMatchObject({ nightlyCents: 300000, baseOccupancy: 2, seasonId: null });
    // PUT again replaces the cell rather than adding a second base price.
    const again = await e.call('PUT', '/rate-prices', { ratePlanId: planId, roomTypeId, nightlyCents: 320000 }, tok.ownerA);
    expect(again.body.id).toBe(base.body.id);
    expect(again.body.nightlyCents).toBe(320000);
    const peak = await e.call('PUT', '/rate-prices', { ratePlanId: planId, roomTypeId, seasonId, nightlyCents: 500000 }, tok.ownerA);
    expect(peak.status).toBe(200);
  });

  it('quotes a stay night by night, with VAT inside, the levy on top and dated cancellation charges', async () => {
    const res = await e.call('POST', '/quotes', { roomTypeId, checkIn: arrive, checkOut: addDays(arrive, 3), adults: 2, children: 1 }, tok.deskA);
    expect(res.status).toBe(201);
    const [q] = res.body.quotes;
    expect(q).toMatchObject({ ratePlanId: planId, available: true, problems: [] });
    // The second PUT replaced the whole base cell, so the child beyond the two included places pays nothing extra.
    expect(q.nights.map((n: any) => [n.season, n.cents])).toEqual([[null, 320000], ['Peak', 500000], [null, 320000]]);
    expect(q.accommodationCents).toBe(1140000);
    expect(q.vatCents).toBe(1140000 - Math.round(1140000 / 1.15));
    expect(q.levyCents).toBe(Math.round((1140000 - q.vatCents) / 100));
    expect(q.cancellation.map((s: any) => s.from)).toEqual([null, addDays(arrive, -14), addDays(arrive, -2)]);
  });

  it('explains why a stay cannot be sold', async () => {
    const res = await e.call('POST', '/quotes', { roomTypeId, checkIn: arrive, checkOut: addDays(arrive, 1), adults: 3 }, tok.deskA);
    const [q] = res.body.quotes;
    expect(q.available).toBe(false);
    expect(q.problems).toEqual(expect.arrayContaining(['Suite takes at most 2 adults.']));
    expect(q.problems.join(' ')).toContain('need at least 2 nights');
  });

  it('refuses a policy in use, and a season reversed in time', async () => {
    expect((await e.call('DELETE', `/cancellation-policies/${policyId}`, undefined, tok.ownerA)).status).toBe(400);
    const bad = await e.call('PATCH', `/seasons/${seasonId}`, { endDate: addDays(arrive, -5) }, tok.ownerA);
    expect(bad.status).toBe(400);
  });

  it('the desk reads and quotes but cannot change prices; housekeeping sees no prices', async () => {
    expect((await e.call('GET', `/rates?propertyId=${propertyId}`, undefined, tok.deskA)).status).toBe(200);
    expect((await e.call('PUT', '/rate-prices', { ratePlanId: planId, roomTypeId, nightlyCents: 1 }, tok.deskA)).status).toBe(403);
    expect((await e.call('GET', `/rates?propertyId=${propertyId}`, undefined, tok.houseA)).status).toBe(403);
    expect((await e.call('POST', '/quotes', { roomTypeId, checkIn: arrive, checkOut: addDays(arrive, 2), adults: 1 }, tok.houseA)).status).toBe(403);
  });

  it('another vendor cannot see, quote or change any of it', async () => {
    expect((await e.call('GET', `/rates?propertyId=${propertyId}`, undefined, tok.ownerB)).status).toBe(404);
    expect((await e.call('POST', '/quotes', { roomTypeId, checkIn: arrive, checkOut: addDays(arrive, 2), adults: 1 }, tok.ownerB)).status).toBe(404);
    expect((await e.call('PATCH', `/rate-plans/${planId}`, { name: 'Mine' }, tok.ownerB)).status).toBe(404);
    expect((await e.call('DELETE', `/seasons/${seasonId}`, undefined, tok.ownerB)).status).toBe(404);
  });

  it('the rates bundle has everything the screen needs', async () => {
    const res = await e.call('GET', `/rates?propertyId=${propertyId}`, undefined, tok.ownerA);
    expect(res.body.property).toMatchObject({ id: propertyId, tourismLevyBps: 100 });
    expect(res.body.roomTypes).toHaveLength(1);
    expect(res.body.plans).toHaveLength(1);
    expect(res.body.seasons).toHaveLength(1);
    expect(res.body.prices).toHaveLength(2);
    expect(res.body.policies).toHaveLength(1);
  });
});
