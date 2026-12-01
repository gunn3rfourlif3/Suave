import 'reflect-metadata';
import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { Test, TestingModuleBuilder } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import * as net from 'node:net';
import { AppModule } from '../../src/app.module';
import { SessionStore } from '@modules/auth/session-store.service';

/**
 * Shared harness for HTTP-level specs: boots the real AppModule the way
 * main.ts does (prefix, validation), captures console OTP codes, and talks to
 * it over fetch.
 *
 * Sessions use the real Redis when REDIS_URL answers; otherwise an in-memory
 * SessionStore stands in and the run says so loudly, because "passed without
 * Redis" must never read as "passed".
 */
export function reachable(url: string, fallbackPort: number): Promise<boolean> {
  const u = new URL(url);
  return new Promise((resolve) => {
    const s = net.connect({ host: u.hostname, port: Number(u.port || fallbackPort) });
    const done = (ok: boolean) => {
      s.destroy();
      resolve(ok);
    };
    s.setTimeout(1000);
    s.once('connect', () => done(true));
    s.once('timeout', () => done(false));
    s.once('error', () => done(false));
  });
}

/** Just enough of SessionStore for sign-in, refresh, logout and impersonation. */
export class MemorySessionStore {
  private readonly live = new Map<string, string>();
  async create(jti: string, userId: string) {
    this.live.set(jti, userId);
  }
  async exists(jti: string) {
    return this.live.has(jti);
  }
  async touch() {
    /* no TTLs in memory */
  }
  async revoke(jti: string) {
    this.live.delete(jti);
  }
  async revokeDevice() {
    /* no devices in these flows */
  }
  onModuleDestroy() {
    /* nothing to close */
  }
}

export const claims = (token: string) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());

export interface E2eApp {
  app: INestApplication;
  /** Every OTP code printed by the console channel, in order. */
  codes: string[];
  redis: boolean;
  call: (method: string, path: string, body?: unknown, token?: string, headers?: Record<string, string>) =>
    Promise<{ status: number; body: any }>;
  signIn: (email: string) => Promise<string>;
  close: () => Promise<void>;
}

/** `configure` lets a spec stand in a provider (a fake OTA calendar, say) before the app compiles. */
export async function bootE2eApp(configure?: (b: TestingModuleBuilder) => TestingModuleBuilder): Promise<E2eApp> {
  if (!process.env.APP_DATABASE_URL) {
    throw new Error('APP_DATABASE_URL must point at the app role, or this would test the owner role, which bypasses RLS.');
  }
  process.env.OTP_CHANNELS = 'console';
  const codes: string[] = [];
  const spy = jest.spyOn(Logger.prototype, 'log').mockImplementation(function (this: Logger, msg: any) {
    const m = /^\[OTP\] .+ -> (\d{6})$/.exec(String(msg));
    if (m) codes.push(m[1]);
  });

  let builder = Test.createTestingModule({ imports: [AppModule] });
  const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
  const redis = await reachable(redisUrl, 6379);
  if (!redis) {
    console.warn(`\n  ⚠ No Redis at ${redisUrl}: sessions use an in-memory store for this run. The Redis path is NOT exercised.\n`);
    builder = builder.overrideProvider(SessionStore).useValue(new MemorySessionStore());
  }
  if (configure) builder = configure(builder);
  // As main.ts: raw bodies and a text parser, for the payment webhooks.
  const app = (await builder.compile()).createNestApplication<NestExpressApplication>({ rawBody: true });
  app.useBodyParser('text', { type: 'text/plain', limit: '256kb' });
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();

  const call: E2eApp['call'] = async (method, path, body, token, headers = {}) => {
    const res = await fetch(`${base}/api${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    const text = await res.text();
    let parsed: any = text;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      /* not JSON (e.g. an image): keep the text */
    }
    return { status: res.status, body: parsed };
  };

  const signIn = async (email: string) => {
    const before = codes.length;
    const req = await call('POST', '/auth/otp/request', { destination: email });
    if (req.status !== 201 || codes.length !== before + 1) throw new Error(`OTP request failed: ${req.status}`);
    const res = await call('POST', '/auth/otp/verify', { destination: email, code: codes[codes.length - 1] });
    if (res.status !== 201) throw new Error(`OTP verify failed: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body.accessToken as string;
  };

  return {
    app,
    codes,
    redis,
    call,
    signIn,
    close: async () => {
      spy.mockRestore();
      await app.close();
    },
  };
}
