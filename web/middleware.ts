import { NextRequest, NextResponse } from 'next/server';
import { brandKeyFromHost } from './lib/brand-shared';
import { bookingPath, hostKind } from './lib/booking-host';

/**
 * Guests reach the direct booking site on `book.` hosts and on a property's
 * own domain; staff reach the back office everywhere else. Both are this one
 * app, so the middleware rewrites a guest host's paths into /book.
 *
 * A bare domain could be a property's own site or a vendor's back-office
 * domain, and only the API knows which, so it is asked once a minute per
 * host. A failed lookup serves the back office: a guest briefly seeing a
 * sign-in page is recoverable, a booking site on the wrong domain is not.
 */
const API = (process.env.API_INTERNAL_BASE ?? process.env.NEXT_PUBLIC_API_BASE ?? 'http://localhost:3100/api').replace(/\/$/, '');
const TTL_MS = 60_000;
const known = new Map<string, { booking: boolean; until: number }>();

async function isPropertyDomain(host: string): Promise<boolean> {
  const hit = known.get(host);
  if (hit && hit.until > Date.now()) return hit.booking;
  let booking = false;
  try {
    const res = await fetch(`${API}/public/booking/site?site=${encodeURIComponent(brandKeyFromHost(host))}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(1200),
    });
    if (res.ok) booking = (await res.json())?.matchedBy === 'domain';
  } catch {
    booking = false;
  }
  if (known.size > 2000) known.clear();
  known.set(host, { booking, until: Date.now() + TTL_MS });
  return booking;
}

/**
 * Tells the root layout this request is the guest's site, so the shell renders
 * it bare even though the browser's path is `/` (usePathname reports the
 * address bar, not the rewrite). Set only here; a copy sent by a browser is
 * dropped first.
 */
const SURFACE_HEADER = 'x-suave-surface';

function pass(req: NextRequest, guest: boolean) {
  const headers = new Headers(req.headers);
  headers.delete(SURFACE_HEADER);
  if (guest) headers.set(SURFACE_HEADER, 'booking');
  return headers;
}

export async function middleware(req: NextRequest) {
  const host = req.headers.get('host') ?? '';
  const kind = hostKind(host);
  const guest = kind === 'booking' || (kind === 'ask' && (await isPropertyDomain(host.toLowerCase().split(':')[0])));
  const target = guest ? bookingPath(req.nextUrl.pathname) : null;
  if (!target) return NextResponse.next({ request: { headers: pass(req, guest) } });
  const url = req.nextUrl.clone();
  url.pathname = target;
  return NextResponse.rewrite(url, { request: { headers: pass(req, true) } });
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|api/).*)'],
};
