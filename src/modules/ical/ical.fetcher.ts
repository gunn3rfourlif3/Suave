import { Injectable } from '@nestjs/common';
import { lookup } from 'node:dns/promises';
import { feedUrlProblem, isPrivateAddress } from './ical.rules';

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 3;

/**
 * Fetches an OTA calendar. The address is typed by a person, so this is a
 * server-side request to wherever they point it: every hop (redirects
 * included) is checked again, names are resolved and refused if any address
 * is private, and the body is capped in size and time.
 *
 * `ICAL_ALLOW_PRIVATE_HOSTS=true` lets development read a calendar from
 * localhost; it is refused in production.
 *
 * A provider of its own so e2e specs can stand in a fake OTA.
 */
@Injectable()
export class IcalFetcher {
  private get allowPrivate() {
    return process.env.ICAL_ALLOW_PRIVATE_HOSTS === 'true' && process.env.NODE_ENV !== 'production';
  }

  async fetch(url: string): Promise<string> {
    let next = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      await this.check(next);
      const res = await fetch(next, {
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { accept: 'text/calendar, text/plain;q=0.9, */*;q=0.1', 'user-agent': 'Suave-Calendar-Sync/1.0' },
      });
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        next = new URL(res.headers.get('location')!, next).toString();
        continue;
      }
      if (!res.ok) throw new Error(`The channel answered ${res.status}${res.status === 404 || res.status === 410 ? ': the calendar address may have been replaced' : ''}.`);
      return this.read(res);
    }
    throw new Error('The calendar address redirected too many times.');
  }

  private async check(url: string) {
    const problem = feedUrlProblem(url, { allowHttp: this.allowPrivate });
    if (problem) throw new Error(problem);
    if (this.allowPrivate) return;
    const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
    const addrs: Array<{ address: string }> = await lookup(host, { all: true }).catch(() => []);
    if (!addrs.length) throw new Error(`Could not find ${host}.`);
    if (addrs.some((a) => isPrivateAddress(a.address))) throw new Error('That address is on a private network.');
  }

  private async read(res: Response): Promise<string> {
    const declared = Number(res.headers.get('content-length') ?? 0);
    if (declared > MAX_BYTES) throw new Error('The calendar is too large.');
    if (!res.body) return '';
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new Error('The calendar is too large.');
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString('utf8');
  }
}
