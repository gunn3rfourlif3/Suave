import 'reflect-metadata';
import { DataSource, QueryRunner } from 'typeorm';

/**
 * The Messaging migration's guarantees, against a real database, in one
 * rolled-back transaction (the pattern of initial-schema.spec.ts): RLS and
 * grants on the new tables, same-vendor keys, a message's words fixed once
 * written, an automation reaching a stay once, and the webhook's
 * SECURITY DEFINER routers working with no tenant set.
 */
const run = process.env.DB_AVAILABLE === '1' ? describe : describe.skip;
const TABLES = ['conversations', 'message_templates', 'messages'];

run('messaging schema (database)', () => {
  let ds: DataSource;
  let q: QueryRunner;
  const sql = <T = any>(text: string, params: unknown[] = []): Promise<T[]> => q.query(text, params);
  const asApp = async (vendorId: string | null) => {
    await sql(`SET LOCAL ROLE suave_app`);
    await sql(`SELECT set_config('app.current_vendor_id', $1, true)`, [vendorId ?? '']);
  };
  const asOwner = () => sql(`RESET ROLE`);
  async function refused(text: string, params: unknown[] = []): Promise<string> {
    await sql('SAVEPOINT expect_fail');
    try {
      await sql(text, params);
    } catch (e: any) {
      await sql('ROLLBACK TO SAVEPOINT expect_fail');
      return String(e?.message ?? e);
    }
    await sql('RELEASE SAVEPOINT expect_fail');
    throw new Error(`expected failure, but it succeeded: ${text}`);
  }

  let vA: string; let vB: string; let pA: string; let pB: string; let gA: string; let gB: string;
  let stayA: string; let tplA: string; let tplB: string; let convA: string; let convB: string;
  const token = 'abcdefghij0123456789';

  beforeAll(async () => {
    ds = new DataSource({ type: 'postgres', url: process.env.DATABASE_URL ?? 'postgres://suave:suave@localhost:5434/suave' });
    await ds.initialize();
    q = ds.createQueryRunner();
    await q.connect();
    const [mig] = await q.query(`SELECT to_regclass('public.messages') AS t`);
    if (!mig?.t) throw new Error('Run `npm run migration:run` first: the messages table is not there.');
    await q.startTransaction();
    [{ id: vA }] = await sql(`INSERT INTO vendors (name) VALUES ('Msg A') RETURNING id`);
    [{ id: vB }] = await sql(`INSERT INTO vendors (name) VALUES ('Msg B') RETURNING id`);
    [{ id: pA }] = await sql(`INSERT INTO properties (vendor_id, name) VALUES ($1, 'A') RETURNING id`, [vA]);
    [{ id: pB }] = await sql(`INSERT INTO properties (vendor_id, name) VALUES ($1, 'B') RETURNING id`, [vB]);
    [{ id: gA }] = await sql(`INSERT INTO guests (vendor_id, name, email) VALUES ($1, 'Thandi', 'thandi@a.test') RETURNING id`, [vA]);
    [{ id: gB }] = await sql(`INSERT INTO guests (vendor_id, name) VALUES ($1, 'Other') RETURNING id`, [vB]);
    const [{ id: tA }] = await sql(`INSERT INTO room_types (vendor_id, property_id, name, max_occupancy) VALUES ($1, $2, 'Suite', 2) RETURNING id`, [vA, pA]);
    const [{ id: rA }] = await sql(`INSERT INTO rooms (vendor_id, property_id, room_type_id, name) VALUES ($1, $2, $3, 'One') RETURNING id`, [vA, pA, tA]);
    [{ id: stayA }] = await sql(
      `INSERT INTO reservations (vendor_id, property_id, room_id, room_type_id, reference, status, check_in, check_out, adults, guest_name, guest_id)
       VALUES ($1, $2, $3, $4, 'M-A', 'confirmed', current_date + 2, current_date + 4, 2, 'Thandi', $5) RETURNING id`, [vA, pA, rA, tA, gA]);
    [{ id: tplA }] = await sql(
      `INSERT INTO message_templates (vendor_id, property_id, name, trigger, offset_days, send_hour, body)
       VALUES ($1, $2, 'Before', 'pre_arrival', 3, 0, 'Hi {{guest_first_name}}') RETURNING id`, [vA, pA]);
    [{ id: tplB }] = await sql(`INSERT INTO message_templates (vendor_id, property_id, name, body) VALUES ($1, $2, 'B', 'x') RETURNING id`, [vB, pB]);
    [{ id: convA }] = await sql(`INSERT INTO conversations (vendor_id, property_id, guest_id, reply_token) VALUES ($1, $2, $3, $4) RETURNING id`, [vA, pA, gA, token]);
    [{ id: convB }] = await sql(`INSERT INTO conversations (vendor_id, property_id, guest_id, reply_token) VALUES ($1, $2, $3, 'zyxwvutsrq9876543210') RETURNING id`, [vB, pB, gB]);
  });

  afterAll(async () => {
    if (q?.isTransactionActive) await q.rollbackTransaction();
    await q?.release();
    await ds?.destroy();
  });

  afterEach(async () => {
    if (q.isTransactionActive) await asOwner();
  });

  it('RLS is enabled and forced, with a tenant policy, on the new tables', async () => {
    const rows = await sql(`
      SELECT c.relname AS t, c.relrowsecurity AS rls, c.relforcerowsecurity AS force,
             (SELECT count(*)::int FROM pg_policies p WHERE p.tablename = c.relname) AS policies
        FROM pg_class c WHERE c.relname = ANY($1) ORDER BY 1`, [TABLES]);
    expect(rows).toEqual(TABLES.map((t) => ({ t, rls: true, force: true, policies: 1 })));
  });

  it('suave_app sees only its own vendor, and nothing without one', async () => {
    await asApp(vA);
    expect((await sql(`SELECT id FROM conversations`)).map((r) => r.id)).toEqual([convA]);
    expect(await refused(`INSERT INTO message_templates (vendor_id, property_id, name, body) VALUES ($1, $2, 'Smuggled', 'x')`, [vB, pB])).toMatch(/row-level security/);
    await asOwner();
    await asApp(null);
    expect(await sql(`SELECT id FROM messages`)).toEqual([]);
    expect(await sql(`SELECT id FROM message_templates`)).toEqual([]);
  });

  it('a message’s words are fixed once written, and nothing is deleted', async () => {
    await asApp(vA);
    const [{ id }] = await sql(
      `INSERT INTO messages (vendor_id, conversation_id, direction, status, body) VALUES ($1, $2, 'out', 'sending', 'Hello') RETURNING id`, [vA, convA]);
    await sql(`UPDATE messages SET status = 'sent', channel = 'email', sent_at = now() WHERE id = $1`, [id]);
    expect(await refused(`UPDATE messages SET body = 'Edited' WHERE id = $1`, [id])).toMatch(/permission denied/);
    expect(await refused(`DELETE FROM messages WHERE id = $1`, [id])).toMatch(/permission denied/);
    expect(await refused(`DELETE FROM message_templates WHERE id = $1`, [tplA])).toMatch(/permission denied/);
    expect(await refused(`DELETE FROM conversations WHERE id = $1`, [convA])).toMatch(/permission denied/);
  });

  it('keys between tenant tables carry the vendor', async () => {
    expect(await refused(`INSERT INTO conversations (vendor_id, property_id, guest_id, reply_token) VALUES ($1, $2, $3, 'aaaaaaaaaaaaaaaaaaaa')`, [vA, pA, gB]))
      .toMatch(/fk_conversations_guest_same_vendor/);
    expect(await refused(`INSERT INTO messages (vendor_id, conversation_id, direction, status, body) VALUES ($1, $2, 'out', 'sending', 'x')`, [vA, convB]))
      .toMatch(/fk_messages_conversation_same_vendor/);
    expect(await refused(`INSERT INTO messages (vendor_id, conversation_id, direction, status, body, template_id) VALUES ($1, $2, 'out', 'sending', 'x', $3)`, [vA, convA, tplB]))
      .toMatch(/fk_messages_template_same_vendor/);
  });

  it('checks hold a message’s shape together', async () => {
    const ins = (cols: string, vals: string) => refused(`INSERT INTO messages (vendor_id, conversation_id, ${cols}) VALUES ($1, $2, ${vals})`, [vA, convA]);
    expect(await ins(`direction, channel, status, body`, `'note', 'email', 'noted', 'x'`)).toMatch(/ck_messages_note/);
    expect(await ins(`direction, status, body`, `'in', 'sent', 'x'`)).toMatch(/ck_messages_inbound|ck_messages_sent_at/);
    expect(await ins(`direction, status, body, sent_at`, `'out', 'sending', 'x', now()`)).toMatch(/ck_messages_sent_at/);
    expect(await ins(`direction, status, body, automation`, `'out', 'sending', 'x', true`)).toMatch(/ck_messages_automation/);
    expect(await refused(`INSERT INTO message_templates (vendor_id, property_id, name, trigger, offset_days, body) VALUES ($1, $2, 'Bad', 'manual', 2, 'x')`, [vA, pA]))
      .toMatch(/ck_templates_offset_has_meaning/);
    expect(await refused(`INSERT INTO message_templates (vendor_id, property_id, name, channels, body) VALUES ($1, $2, 'Bad2', '{push}', 'x')`, [vA, pA]))
      .toMatch(/check constraint/);
    expect(await refused(`INSERT INTO message_templates (vendor_id, property_id, name, body) VALUES ($1, $2, 'BEFORE', 'x')`, [vA, pA]))
      .toMatch(/uq_templates_property_name/);
  });

  it('an automation reaches a stay once', async () => {
    const add = () => sql(
      `INSERT INTO messages (vendor_id, conversation_id, reservation_id, direction, status, template_id, automation, body)
       VALUES ($1, $2, $3, 'out', 'sending', $4, true, 'x')`, [vA, convA, stayA, tplA]);
    await sql('SAVEPOINT due');
    expect((await sql(`SELECT * FROM messaging_due(500)`)).filter((r) => r.reservationId === stayA)).toEqual([{ vendorId: vA, reservationId: stayA, templateId: tplA }]);
    await add();
    expect(await refused(`INSERT INTO messages (vendor_id, conversation_id, reservation_id, direction, status, template_id, automation, body)
       VALUES ($1, $2, $3, 'out', 'sending', $4, true, 'y')`, [vA, convA, stayA, tplA])).toMatch(/uq_messages_automation/);
    expect((await sql(`SELECT * FROM messaging_due(500)`)).filter((r) => r.reservationId === stayA)).toEqual([]);
    await sql('ROLLBACK TO SAVEPOINT due');
  });

  it('an inbound message is recorded once per gateway id', async () => {
    const add = () => sql(
      `INSERT INTO messages (vendor_id, conversation_id, direction, channel, status, body, provider_ref) VALUES ($1, $2, 'in', 'whatsapp', 'received', 'hi', 'wamid.1')`,
      [vA, convA]);
    await add();
    expect(await refused(`INSERT INTO messages (vendor_id, conversation_id, direction, channel, status, body, provider_ref) VALUES ($1, $2, 'in', 'whatsapp', 'received', 'hi', 'wamid.1')`, [vA, convA]))
      .toMatch(/uq_messages_inbound_ref/);
  });

  it('the webhook routers work for suave_app with no tenant set, and return camelCase', async () => {
    await sql(`INSERT INTO messages (vendor_id, conversation_id, direction, channel, status, recipient, body, sent_at)
               VALUES ($1, $2, 'out', 'sms', 'sent', '+27820000001', 'x', now())`, [vA, convA]);
    await asApp(null);
    expect(await sql(`SELECT * FROM conversation_by_token($1)`, [token])).toEqual([{ vendorId: vA, conversationId: convA }]);
    expect(await sql(`SELECT * FROM conversation_by_token('nope')`)).toEqual([]);
    expect(await sql(`SELECT * FROM conversation_for_recipient('+27820000001')`)).toEqual([{ vendorId: vA, conversationId: convA }]);
    expect(Array.isArray(await sql(`SELECT * FROM messaging_due(10)`))).toBe(true);
  });

  it('suave_app has exactly the grants it needs', async () => {
    const rows = await sql(`
      SELECT table_name AS t, string_agg(privilege_type, ',' ORDER BY privilege_type) AS p
        FROM information_schema.role_table_grants WHERE grantee = 'suave_app' AND table_name = ANY($1) GROUP BY 1 ORDER BY 1`, [TABLES]);
    expect(rows).toEqual([
      { t: 'conversations', p: 'INSERT,SELECT,UPDATE' },
      { t: 'message_templates', p: 'INSERT,SELECT,UPDATE' },
      { t: 'messages', p: 'INSERT,SELECT' },
    ]);
  });
});
