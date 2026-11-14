import 'reflect-metadata';
import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import * as net from 'node:net';
import { AppModule } from '../src/app.module';
import { SessionStore } from '@modules/auth/session-store.service';

/**
 * OTP sign-in end to end, over HTTP, against the real database:
 * request -> verify -> authenticated call -> refresh -> logout.
 *
 * The API connects as `suave_app` (APP_DATABASE_URL), so this also proves the
 * login path works under RLS: the vendor in the token can only have come from
 * the SECURITY DEFINER lookup, since the app role cannot read memberships
 * without a vendor context.
 *
 * Sessions use the real Redis when REDIS_URL answers. When it does not, an
 * in-memory SessionStore stands in and the run says so loudly: the database
 * path is still proven, the Redis path is not (session-revocation.spec covers
 * the store's own logic).
 */
const run = process.env.DB_AVAILABLE === '1' ? describe : describe.skip;

function reachable(url: string): Promise<boolean> {
  const u = new URL(url);
  return new Promise((resolve) => {
    const s = net.connect({ host: u.hostname, port: Number(u.port || 6379) });
    const done = (ok: boolean) => { s.destroy(); resolve(ok); };
    s.setTimeout(1000);
    s.once('connect', () => done(true));
    s.once('timeout', () => done(false));
    s.once('error', () => done(false));
  });
}

/** Just enough of SessionStore for this flow; anything else fails the test. */
class MemorySessionStore {
  private readonly live = new Map<string, string>();
  async create(jti: string, userId: string) { this.live.set(jti, userId); }
  async exists(jti: string) { return this.live.has(jti); }
  async touch() { /* no TTLs in memory */ }
  async revoke(jti: string) { this.live.delete(jti); }
  async revokeDevice() { /* no devices in this flow */ }
  onModuleDestroy() { /* nothing to close */ }
}

const claims = (token: string) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());

run('OTP sign-in end to end (database)', () => {
  let app: INestApplication;
  let base: string;
  let owner: DataSource;
  let vendorId: string;
  let email: string;
  const codes: string[] = [];

  const call = async (method: string, path: string, body?: unknown, token?: string) => {
    const res = await fetch(`${base}/api${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : undefined };
  };

  beforeAll(async () => {
    if (!process.env.APP_DATABASE_URL) {
      throw new Error('APP_DATABASE_URL must point at suave_app, or this would test the owner role, which bypasses RLS.');
    }
    process.env.OTP_CHANNELS = 'console';
    // The console channel is the only place the plaintext code exists.
    jest.spyOn(Logger.prototype, 'log').mockImplementation(function (this: Logger, msg: any) {
      const m = /^\[OTP\] .+ -> (\d{6})$/.exec(String(msg));
      if (m) codes.push(m[1]);
    });

    owner = new DataSource({ type: 'postgres', url: process.env.DATABASE_URL });
    await owner.initialize();
    const suffix = Math.random().toString(36).slice(2, 10);
    email = `e2e-${suffix}@auth.test`;
    [{ id: vendorId }] = await owner.query(
      `INSERT INTO vendors (name, slug) VALUES ($1, $2) RETURNING id`, [`E2E ${suffix}`, `e2e-${suffix}`],
    );
    const [{ id: userId }] = await owner.query(`INSERT INTO users (name, email) VALUES ('E2E', $1) RETURNING id`, [email]);
    await owner.query(`INSERT INTO memberships (vendor_id, user_id, role) VALUES ($1, $2, 'manager')`, [vendorId, userId]);

    let builder = Test.createTestingModule({ imports: [AppModule] });
    const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
    if (!(await reachable(redisUrl))) {
      console.warn(`\n  ⚠ No Redis at ${redisUrl}: sessions use an in-memory store for this run. The Redis path is NOT exercised.\n`);
      builder = builder.overrideProvider(SessionStore).useValue(new MemorySessionStore());
    }
    const mod = await builder.compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  }, 60_000);

  afterAll(async () => {
    jest.restoreAllMocks();
    await app?.close();
    if (owner?.isInitialized) {
      // No ledger rows were written, so the fixture can be removed outright.
      await owner.query(`DELETE FROM otp_challenges WHERE destination = $1`, [email]);
      await owner.query(`DELETE FROM memberships WHERE vendor_id = $1`, [vendorId]);
      await owner.query(`DELETE FROM users WHERE email = $1`, [email]);
      await owner.query(`DELETE FROM vendors WHERE id = $1`, [vendorId]);
      await owner.destroy();
    }
  });

  it('runs as suave_app, which cannot bypass RLS', async () => {
    const [r] = await app.get(DataSource).query(
      `SELECT current_user AS u, (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) AS b`,
    );
    expect(r).toEqual({ u: 'suave_app', b: false });
  });

  let accessToken: string;

  it('requests a code and stores only its hash', async () => {
    const res = await call('POST', '/auth/otp/request', { destination: email });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ sent: true });
    expect(codes).toHaveLength(1);
    const [row] = await owner.query(`SELECT code_hash FROM otp_challenges WHERE destination = $1`, [email]);
    expect(row.code_hash).not.toContain(codes[0]);
  });

  it('refuses a wrong code and counts the attempt', async () => {
    const wrong = codes[0] === '000000' ? '111111' : '000000';
    expect((await call('POST', '/auth/otp/verify', { destination: email, code: wrong })).status).toBe(401);
    const [row] = await owner.query(`SELECT attempts FROM otp_challenges WHERE destination = $1`, [email]);
    expect(row.attempts).toBe(1);
  });

  it('verifies the right code into a token for the right property and role', async () => {
    const res = await call('POST', '/auth/otp/verify', { destination: email, code: codes[0] });
    expect(res.status).toBe(201);
    accessToken = res.body.accessToken;
    expect(claims(accessToken)).toMatchObject({ vendorId, roles: ['manager'], jti: expect.any(String) });
  });

  it('will not accept the same code twice', async () => {
    expect((await call('POST', '/auth/otp/verify', { destination: email, code: codes[0] })).status).toBe(401);
  });

  it('authenticates with the token', async () => {
    const res = await call('GET', '/auth/me', undefined, accessToken);
    expect(res.status).toBe(200);
    expect(res.body.email).toBe(email);
  });

  it('refreshes into the same session with the same identity', async () => {
    const res = await call('POST', '/auth/refresh', undefined, accessToken);
    expect(res.status).toBe(201);
    const before = claims(accessToken);
    const after = claims(res.body.accessToken);
    expect(after).toMatchObject({ sub: before.sub, vendorId, roles: ['manager'], jti: before.jti });
    accessToken = res.body.accessToken;
    expect((await call('GET', '/me/profile', undefined, accessToken)).status).toBe(200);
  });

  it('logout revokes the session immediately', async () => {
    expect((await call('POST', '/auth/logout', {}, accessToken)).status).toBe(201);
    expect((await call('GET', '/auth/me', undefined, accessToken)).status).toBe(401);
  });
});
