import 'reflect-metadata';
import { createHmac } from 'node:crypto';
import { DataSource } from 'typeorm';
import { bootE2eApp, E2eApp } from './support/e2e-app';
import { todayIn } from '../src/modules/rates/rates.service';
import { TenantRunner } from '../src/common/tenancy/tenant-runner.service';
import { MessagingService } from '../src/modules/messaging/messaging.service';

/**
 * Guest messaging over HTTP, as suave_app: a property's templates appear on
 * first look, the desk writes to a booking's guest and adds a note, the
 * guest's emailed reply finds its thread by token (once, however often the
 * relay redelivers it), the webhooks fail closed, a pre-arrival automation
 * goes to a stay once, and housekeeping and another vendor see nothing.
 */
const run = process.env.DB_AVAILABLE === '1' ? describe : describe.skip;

run('guest messaging (database)', () => {
  let e: E2eApp;
  let owner: DataSource;
  const suffix = Math.random().toString(36).slice(2, 10);
  const vendors: string[] = [];
  const emails = { ownerA: `owner-a-${suffix}@msg.test`, deskA: `desk-a-${suffix}@msg.test`, hkA: `hk-a-${suffix}@msg.test`, ownerB: `owner-b-${suffix}@msg.test` };
  const tok: Record<keyof typeof emails, string> = {} as any;
  let propertyId: string; let guestId: string; let stayId: string; let conversationId: string;
  const guestEmail = `naledi-${suffix}@guest.test`;
  const today = todayIn('Africa/Johannesburg');
  const plus = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  const secret = 'inbound-test-secret';
  const signed = (payload: unknown) => {
    const raw = JSON.stringify(payload);
    return { raw, sig: createHmac('sha256', secret).update(raw).digest('hex') };
  };

  beforeAll(async () => {
    delete process.env.MESSAGE_INBOUND_SECRET;
    delete process.env.WHATSAPP_APP_SECRET;
    delete process.env.INBOUND_EMAIL_ADDRESS;
    owner = new DataSource({ type: 'postgres', url: process.env.DATABASE_URL });
    await owner.initialize();
    for (const name of ['A', 'B']) {
      const [{ id }] = await owner.query(`INSERT INTO vendors (name, slug) VALUES ($1, $2) RETURNING id`, [`Msg ${name} ${suffix}`, `msg-${name.toLowerCase()}-${suffix}`]);
      vendors.push(id);
    }
    const member = async (key: keyof typeof emails, vendorId: string, role: string) => {
      const [{ id }] = await owner.query(`INSERT INTO users (name, email) VALUES ($1, $2) RETURNING id`, [`Msg ${key}`, emails[key]]);
      await owner.query(`INSERT INTO memberships (vendor_id, user_id, role) VALUES ($1, $2, $3)`, [vendorId, id, role]);
    };
    await member('ownerA', vendors[0], 'vendor_owner');
    await member('deskA', vendors[0], 'front_desk');
    await member('hkA', vendors[0], 'housekeeping');
    await member('ownerB', vendors[1], 'vendor_owner');
    [{ id: propertyId }] = await owner.query(`INSERT INTO properties (vendor_id, name, email) VALUES ($1, 'Kloof Test', 'stay@kloof.test') RETURNING id`, [vendors[0]]);
    const [{ id: typeId }] = await owner.query(
      `INSERT INTO room_types (vendor_id, property_id, name, max_occupancy) VALUES ($1, $2, 'Garden Suite', 2) RETURNING id`, [vendors[0], propertyId]);
    const [{ id: roomId }] = await owner.query(
      `INSERT INTO rooms (vendor_id, property_id, room_type_id, name) VALUES ($1, $2, $3, 'Fynbos') RETURNING id`, [vendors[0], propertyId, typeId]);
    [{ id: guestId }] = await owner.query(`INSERT INTO guests (vendor_id, name, preferred_name, email) VALUES ($1, 'Naledi Dube', 'Naledi', $2) RETURNING id`, [vendors[0], guestEmail]);
    [{ id: stayId }] = await owner.query(
      `INSERT INTO reservations (vendor_id, property_id, room_id, room_type_id, reference, status, check_in, check_out, adults, guest_name, guest_email, guest_id, confirmed_at)
       VALUES ($1, $2, $3, $4, $5, 'confirmed', $6::date, $7::date, 2, 'Naledi Dube', $8, $9, now() - interval '3 days') RETURNING id`,
      [vendors[0], propertyId, roomId, typeId, `MSG-${suffix}`.toUpperCase(), plus(2), plus(4), guestEmail, guestId]);
    e = await bootE2eApp();
    for (const k of Object.keys(emails) as (keyof typeof emails)[]) tok[k] = await e.signIn(emails[k]);
  }, 90_000);

  afterAll(async () => {
    await e?.close();
    delete process.env.MESSAGE_INBOUND_SECRET;
    if (owner?.isInitialized) {
      await owner.transaction(async (m) => {
        await m.query(`SET LOCAL session_replication_role = replica`);
        for (const t of ['messages', 'conversations', 'message_templates', 'reservation_events', 'reservations', 'guest_consents', 'guests',
          'rooms', 'room_types', 'properties', 'memberships']) {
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

  it('a property is given the default templates the first time they are read', async () => {
    const res = await e.call('GET', `/message-templates?propertyId=${propertyId}`, undefined, tok.deskA);
    expect(res.status).toBe(200);
    expect(res.body.map((t: any) => t.trigger)).toEqual(['booking_confirmed', 'pre_arrival', 'post_stay', 'manual']);
    const again = await e.call('GET', `/message-templates?propertyId=${propertyId}`, undefined, tok.deskA);
    expect(again.body).toHaveLength(4);
  });

  it('owners write templates, the desk may not, and bad placeholders are named', async () => {
    const body = { propertyId, name: 'Late checkout', trigger: 'manual', body: 'Dear {{guest_first_name}}, until 12:00 is fine.' };
    expect((await e.call('POST', '/message-templates', body, tok.deskA)).status).toBe(403);
    const bad = await e.call('POST', '/message-templates', { ...body, body: 'Hi {{guest_nme}}' }, tok.ownerA);
    expect(bad.status).toBe(400);
    expect(bad.body.message).toMatch(/\{\{guest_nme\}\}/);
    const ok = await e.call('POST', '/message-templates', body, tok.ownerA);
    expect(ok.status).toBe(201);
    expect((await e.call('POST', '/message-templates', body, tok.ownerA)).status).toBe(409);
    const prev = await e.call('POST', `/message-templates/${ok.body.id}/preview`, { reservationId: stayId }, tok.deskA);
    expect(prev.status).toBe(201);
    expect(prev.body.body).toBe('Dear Naledi, until 12:00 is fine.');
    expect(prev.body.html).toContain('Kloof Test');
  });

  it('the desk writes to a booking’s guest; the message keeps how it was delivered', async () => {
    const start = await e.call('POST', '/conversations', { reservationId: stayId }, tok.deskA);
    expect(start.status).toBe(201);
    conversationId = start.body.id;
    expect(start.body.guest).toMatchObject({ id: guestId, email: guestEmail });
    const sent = await e.call('POST', `/conversations/${conversationId}/messages`,
      { body: 'Dear {{guest_first_name}}, your room is ready from {{check_in_time}}.', subject: 'Your room' }, tok.deskA);
    expect(sent.status).toBe(201);
    expect(sent.body).toMatchObject({ direction: 'out', status: 'sent', channel: 'email', recipient: guestEmail, reservationId: stayId });
    expect(sent.body.body).toBe('Dear Naledi, your room is ready from 14:00.');
    const note = await e.call('POST', `/conversations/${conversationId}/notes`, { body: 'Prefers WhatsApp.' }, tok.deskA);
    expect(note.body).toMatchObject({ direction: 'note', status: 'noted' });
    const again = await e.call('POST', '/conversations', { guestId, propertyId }, tok.ownerA);
    expect(again.body.id).toBe(conversationId);
    expect(again.body.messages).toHaveLength(2);
    const forStay = await e.call('GET', `/reservations/${stayId}/messages`, undefined, tok.deskA);
    expect(forStay.body.conversationId).toBe(conversationId);
  });

  it('housekeeping and another vendor see no guest correspondence', async () => {
    expect((await e.call('GET', `/conversations?propertyId=${propertyId}`, undefined, tok.hkA)).status).toBe(403);
    expect((await e.call('GET', `/conversations/${conversationId}`, undefined, tok.ownerB)).status).toBe(404);
    expect((await e.call('POST', `/conversations/${conversationId}/messages`, { body: 'x' }, tok.ownerB)).status).toBe(404);
    expect((await e.call('GET', `/message-templates?propertyId=${propertyId}`, undefined, tok.ownerB)).status).toBe(404);
  });

  it('the inbound webhook fails closed and refuses a bad signature', async () => {
    const payload = { from: guestEmail, text: 'x' };
    expect((await e.call('POST', '/webhooks/messages/email', payload)).status).toBe(503);
    process.env.MESSAGE_INBOUND_SECRET = secret;
    expect((await e.call('POST', '/webhooks/messages/email', payload, undefined, { 'x-suave-signature': 'bad' })).status).toBe(401);
    expect((await e.call('POST', '/webhooks/messages/whatsapp', {})).status).toBe(503);
    expect((await e.call('POST', '/webhooks/messages/push', {})).status).toBe(404);
  });

  it('an emailed reply finds its thread by token, once, and shows as unread', async () => {
    process.env.MESSAGE_INBOUND_SECRET = secret;
    const [{ token }] = await owner.query(`SELECT reply_token AS token FROM conversations WHERE id = $1`, [conversationId]);
    const { raw, sig } = signed({
      from: `Naledi <${guestEmail.toUpperCase()}>`, to: [`guests+${token}@in.suave.test`], subject: 'Re: Your room',
      text: 'Lovely, we will be there at 15:00.\n\nOn Tue wrote:\n> Dear Naledi', id: `<reply-${suffix}@guest.test>`,
    });
    const first = await e.call('POST', '/webhooks/messages/email', raw, undefined, { 'x-suave-signature': sig });
    expect(first).toEqual({ status: 200, body: { received: 1, routed: 1 } });
    await e.call('POST', '/webhooks/messages/email', raw, undefined, { 'x-suave-signature': sig });
    const unread = await e.call('GET', `/conversations?propertyId=${propertyId}&show=unread`, undefined, tok.deskA);
    expect(unread.body.map((c: any) => c.id)).toEqual([conversationId]);
    const thread = await e.call('GET', `/conversations/${conversationId}`, undefined, tok.deskA);
    const inbound = thread.body.messages.filter((m: any) => m.direction === 'in');
    expect(inbound).toHaveLength(1);
    expect(inbound[0]).toMatchObject({ body: 'Lovely, we will be there at 15:00.', reservationId: stayId, channel: 'email' });
    await e.call('POST', `/conversations/${conversationId}/read`, undefined, tok.deskA);
    expect((await e.call('GET', `/conversations/unread?propertyId=${propertyId}`, undefined, tok.deskA)).body).toEqual({ unread: 0 });
    // Unroutable but verified: accepted so the relay stops retrying, put nowhere.
    const lost = signed({ from: 'stranger@nowhere.test', text: 'hello?' });
    expect((await e.call('POST', '/webhooks/messages/email', lost.raw, undefined, { 'x-suave-signature': lost.sig })).body).toEqual({ received: 1, routed: 0 });
  });

  it('a pre-arrival automation goes to the stay once', async () => {
    const [tpl] = await owner.query(`SELECT id FROM message_templates WHERE property_id = $1 AND trigger = 'pre_arrival'`, [propertyId]);
    await owner.query(`UPDATE message_templates SET send_hour = 0 WHERE id = $1`, [tpl.id]);
    const due = await owner.query(`SELECT * FROM messaging_due(5000)`);
    expect(due).toEqual(expect.arrayContaining([{ vendorId: vendors[0], reservationId: stayId, templateId: tpl.id }]));
    const runner = e.app.get(TenantRunner);
    const svc = e.app.get(MessagingService);
    expect(await runner.runInVendorContext(vendors[0], () => svc.runAutomation(stayId, tpl.id))).toBe('sent');
    expect(await runner.runInVendorContext(vendors[0], () => svc.runAutomation(stayId, tpl.id))).toBe('skipped');
    const rows = await owner.query(`SELECT status, body FROM messages WHERE reservation_id = $1 AND template_id = $2 AND automation`, [stayId, tpl.id]);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('sent');
    expect(rows[0].body).toMatch(/^Dear Naledi,/);
    expect((await owner.query(`SELECT * FROM messaging_due(5000)`)).filter((d: any) => d.reservationId === stayId && d.templateId === tpl.id)).toEqual([]);
  });
});
