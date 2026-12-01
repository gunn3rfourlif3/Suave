import { authHeader, eventFromError, framesFromStack, parseDsn, toEnvelope } from '../src/common/observability/sentry-envelope';
import { ReportingLogger } from '../src/common/observability/reporting-logger';
import { REDACTED, scrub } from '../src/common/observability/scrub';
import { ErrorReporter } from '../src/common/observability/error-reporter';

describe('Sentry DSN', () => {
  it('finds the envelope endpoint and key', () => {
    expect(parseDsn('https://abc123@o1.ingest.sentry.io/4507')).toEqual({
      endpoint: 'https://o1.ingest.sentry.io/api/4507/envelope/', publicKey: 'abc123', dsn: 'https://abc123@o1.ingest.sentry.io/4507',
    });
  });
  it('keeps a path prefix for self-hosted collectors', () => {
    expect(parseDsn('https://k@errors.example.co.za/glitchtip/12')?.endpoint).toBe('https://errors.example.co.za/glitchtip/api/12/envelope/');
  });
  it('refuses what is not a DSN', () => {
    for (const bad of ['', 'nonsense', 'https://o1.ingest.sentry.io/4507', 'https://k@host/project', 'ftp://k@host/1']) expect(parseDsn(bad)).toBeNull();
  });
});

describe('error events', () => {
  const dsn = parseDsn('https://abc123@o1.ingest.sentry.io/4507')!;

  it('reads V8 stacks oldest frame first and marks library frames', () => {
    const frames = framesFromStack('Error: x\n    at FolioService.post (/app/dist/modules/ledger/folio.service.js:10:5)\n    at /app/node_modules/typeorm/index.js:1:1\n    at processTicksAndRejections (node:internal/process/task_queues:95:5)');
    expect(frames.map((f) => f.in_app)).toEqual([false, false, true]);
    expect(frames[2]).toMatchObject({ function: 'FolioService.post', lineno: 10, colno: 5 });
  });

  it('carries no guest data: message, URL, headers and body are scrubbed', () => {
    const err = new Error('duplicate key (email)=(thandi@example.co.za) for 8001015009087');
    const ev = eventFromError(err, {
      requestId: 'r1', method: 'PUT', url: '/api/guests/1/special?token=abc', statusCode: 500, vendorId: 'v1', userId: 'u1',
      headers: { authorization: 'Bearer x', 'user-agent': 'jest' },
      body: { allergies: 'peanuts', health: 'asthma', consent: { method: 'verbal' }, note: 'call 0821234567' },
    }, { environment: 'production', release: 'abc', now: new Date('2026-11-30T10:00:00Z'), eventId: '11111111-2222-3333-4444-555555555555' });
    const text = JSON.stringify(ev);
    for (const leak of ['thandi@', '8001015009087', 'peanuts', 'asthma', 'Bearer', 'token=abc', '0821234567']) expect(text).not.toContain(leak);
    expect(ev.event_id).toBe('11111111222233334444555555555555');
    expect(ev.tags).toMatchObject({ requestId: 'r1', route: `PUT /api/guests/1/special?token=${REDACTED}`, statusCode: '500', vendorId: 'v1' });
    expect(ev.user).toEqual({ id: 'u1' });
    expect(ev.release).toBe('abc');
  });

  it('wraps an event in an envelope Sentry accepts', () => {
    const ev = eventFromError('plain string', { job: 'retention' });
    const [head, item, payload] = toEnvelope(ev, dsn, new Date('2026-11-30T10:00:00Z')).split('\n');
    expect(JSON.parse(head)).toMatchObject({ event_id: ev.event_id, dsn: dsn.dsn, sent_at: '2026-11-30T10:00:00.000Z' });
    expect(JSON.parse(item)).toEqual({ type: 'event', length: Buffer.byteLength(payload) });
    expect(JSON.parse(payload).tags.job).toBe('retention');
    expect(authHeader(dsn)).toContain('sentry_key=abc123');
  });

  it('scrubs Suave\'s own sensitive fields by name', () => {
    const out = scrub({ special: { allergies: 'x' }, guestName: 'T Mokoena', body: 'Dear Thandi', vipNote: 'ex-minister', adults: 2 }) as any;
    expect(out).toEqual({ special: REDACTED, guestName: REDACTED, body: REDACTED, vipNote: REDACTED, adults: 2 });
  });
});

describe('error reporter over HTTP', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
    delete process.env.SENTRY_DSN;
  });

  it('posts to the envelope endpoint when only a DSN is configured, and flushes before exit', async () => {
    process.env.SENTRY_DSN = 'https://abc123@o1.ingest.sentry.io/4507';
    const calls: any[] = [];
    global.fetch = (async (url: any, init: any) => { calls.push({ url, init }); return { ok: true, status: 200 } as any; }) as any;
    const r = new ErrorReporter();
    await r.onModuleInit();
    r.capture(new Error('boom'), { job: 'ledger' });
    await r.flush();
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://o1.ingest.sentry.io/api/4507/envelope/');
    expect(calls[0].init.headers['X-Sentry-Auth']).toContain('sentry_key=abc123');
  });

  it('does nothing without a DSN, and never throws when the collector is down', async () => {
    const r = new ErrorReporter();
    await r.onModuleInit();
    expect(() => r.capture(new Error('x'))).not.toThrow();
    process.env.SENTRY_DSN = 'https://abc123@o1.ingest.sentry.io/4507';
    global.fetch = (async () => { throw new Error('offline'); }) as any;
    const r2 = new ErrorReporter();
    await r2.onModuleInit();
    r2.capture(new Error('x'));
    await expect(r2.flush()).resolves.toBeUndefined();
  });
});

describe('reporting logger', () => {
  it('sends logged errors from jobs, but not the ones the exception filter already sent', () => {
    const seen: Array<{ message: string; job?: string }> = [];
    const logger = new ReportingLogger();
    logger.attach({ capture: (e: Error, ctx: any) => seen.push({ message: e.message, job: ctx.job }) } as any);
    jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    logger.error('Could not charge nights for reservation r1: deadlock', 'RevenueRecognition');
    logger.error('GET /x 500 [id] Error', 'Exception');
    logger.log('fine', 'Bootstrap');
    jest.restoreAllMocks();
    expect(seen).toEqual([{ message: 'Could not charge nights for reservation r1: deadlock', job: 'RevenueRecognition' }]);
  });
});
