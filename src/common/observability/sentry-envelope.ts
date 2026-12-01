import { randomUUID } from 'node:crypto';
import { scrub, scrubHeaders, scrubString, scrubUrl } from './scrub';
import type { ErrorContext } from './error-reporter';

/**
 * Sentry's ingestion protocol spoken directly, so error tracking works with
 * nothing but SENTRY_DSN: no SDK in package.json, nothing to keep patched, and
 * the only thing that leaves the box is the event built here, already
 * scrubbed. Any Sentry-compatible collector (Sentry, GlitchTip, Bugsink)
 * accepts it. If @sentry/node is installed the reporter uses that instead.
 */

export interface Dsn { endpoint: string; publicKey: string; dsn: string }

/** https://<key>@<host>[/<path>]/<project>  ->  https://<host>[/<path>]/api/<project>/envelope/ */
export function parseDsn(raw: string | undefined): Dsn | null {
  if (!raw?.trim()) return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const parts = u.pathname.split('/').filter(Boolean);
    const project = parts.pop();
    if (!u.username || !project || !/^\d+$/.test(project)) return null;
    const path = parts.length ? `/${parts.join('/')}` : '';
    return { endpoint: `${u.protocol}//${u.host}${path}/api/${project}/envelope/`, publicKey: u.username, dsn: raw.trim() };
  } catch {
    return null;
  }
}

interface Frame { function?: string; filename?: string; lineno?: number; colno?: number; in_app?: boolean }

/** V8 stack lines into Sentry frames, oldest first as Sentry expects. */
export function framesFromStack(stack: string | undefined): Frame[] {
  if (!stack) return [];
  const frames: Frame[] = [];
  for (const line of stack.split('\n').slice(1, 51)) {
    const m = line.match(/^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/);
    if (!m) continue;
    const filename = m[2];
    frames.push({
      function: m[1] || '<anonymous>',
      filename,
      lineno: Number(m[3]),
      colno: Number(m[4]),
      in_app: !filename.includes('node_modules') && !filename.startsWith('node:'),
    });
  }
  return frames.reverse();
}

export interface EventOptions { environment?: string; release?: string; level?: 'error' | 'warning' | 'fatal'; now?: Date; eventId?: string }

export function eventFromError(error: unknown, ctx: ErrorContext = {}, opt: EventOptions = {}) {
  const err = error instanceof Error ? error : new Error(typeof error === 'string' ? error : 'Non-error thrown');
  const tags: Record<string, string> = { requestId: ctx.requestId ?? 'none' };
  if (ctx.method || ctx.url) tags.route = `${ctx.method ?? ''} ${scrubUrl(ctx.url ?? '')}`.trim();
  if (ctx.statusCode) tags.statusCode = String(ctx.statusCode);
  if (ctx.vendorId) tags.vendorId = ctx.vendorId;
  if (ctx.job) tags.job = ctx.job;
  return {
    event_id: (opt.eventId ?? randomUUID()).replace(/-/g, ''),
    timestamp: (opt.now ?? new Date()).getTime() / 1000,
    platform: 'node',
    level: opt.level ?? 'error',
    environment: opt.environment ?? 'development',
    ...(opt.release ? { release: opt.release } : {}),
    tags,
    ...(ctx.userId ? { user: { id: ctx.userId } } : {}),
    // Messages can quote data ("duplicate key (email)=(x@y)"), so they are
    // scrubbed like everything else.
    exception: { values: [{ type: err.name, value: scrubString(err.message ?? ''), stacktrace: { frames: framesFromStack(err.stack) } }] },
    ...(ctx.method || ctx.url || ctx.headers || ctx.body !== undefined
      ? { request: { method: ctx.method, url: scrubUrl(ctx.url ?? ''), headers: scrubHeaders(ctx.headers ?? {}), data: scrub(ctx.body) } }
      : {}),
  };
}

/** One event in Sentry's envelope format: a header line, an item header, the payload. */
export function toEnvelope(event: { event_id: string }, dsn: Dsn, sentAt = new Date()): string {
  const payload = JSON.stringify(event);
  return [
    JSON.stringify({ event_id: event.event_id, dsn: dsn.dsn, sent_at: sentAt.toISOString() }),
    JSON.stringify({ type: 'event', length: Buffer.byteLength(payload) }),
    payload,
  ].join('\n');
}

export function authHeader(dsn: Dsn): string {
  return `Sentry sentry_version=7, sentry_client=suave/1.0, sentry_key=${dsn.publicKey}`;
}
