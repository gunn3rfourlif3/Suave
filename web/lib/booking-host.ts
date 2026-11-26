// Which requests the web app answers with the direct booking site rather
// than the back office. Pure (no 'use client', no window) because the
// middleware imports it, and test/web-booking-host.spec.ts pins it.

import { brandKeyFromHost, PLATFORM_DOMAIN } from './brand-shared';

/** How a host relates to the booking site. */
export type HostKind =
  /** `book.<slug>.suave.test`, `book.<vendor domain>`: always the booking site. */
  | 'booking'
  /** A bare domain that might be a property's own site; only the API knows. */
  | 'ask'
  /** The back office: platform hosts, `app.` hosts, slugs on the platform, localhost. */
  | 'office';

function clean(rawHost: string): string {
  return (rawHost || '').trim().toLowerCase().split(':')[0].replace(/\.$/, '');
}

export function hostKind(rawHost: string): HostKind {
  const host = clean(rawHost);
  if (!host || host === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.startsWith('[')) return 'office';
  const labels = host.split('.');
  const key = brandKeyFromHost(host);
  // brandKeyFromHost strips `book.` only when what remains is still a domain,
  // so `book.co.za` is not mistaken for a booking label.
  if (labels[0] === 'book' && key !== host) return key === PLATFORM_DOMAIN ? 'office' : 'booking';
  if (labels[0] === 'app' || labels[0] === 'api') return 'office';
  // Anything on Suave's own domain is Suave's: the platform or a property slug.
  if (key === PLATFORM_DOMAIN || !key.includes('.')) return 'office';
  return 'ask';
}

/** Paths that keep their meaning on a booking host; everything else is the site. */
const KEEP = ['/book', '/pay', '/_next', '/api'];

/**
 * Where a path on a booking host is served from: `/` is `/book`, the guest's
 * payment pages stay where they are, and anything else (the back office's
 * /login, /calendar) lands inside /book, where it does not exist. The back
 * office is simply not reachable on a guest-facing domain.
 */
export function bookingPath(pathname: string): string | null {
  const p = pathname || '/';
  if (KEEP.some((k) => p === k || p.startsWith(`${k}/`))) return null;
  if (/^\/(favicon\.ico|robots\.txt)$/.test(p)) return null;
  return p === '/' ? '/book' : `/book${p}`;
}
