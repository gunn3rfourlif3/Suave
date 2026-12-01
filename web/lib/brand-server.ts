import 'server-only';
import { cache } from 'react';
import { headers } from 'next/headers';
import { Branding, SUAVE_BRAND, brandKeyFromHost, isPlatformHostFor } from './brand-shared';
import { API_BASE } from './config';

/**
 * Inside Docker the web container reaches the API by service name, not by the
 * public URL the browser uses, so the server may be given its own base.
 */
const SERVER_API_BASE = (process.env.API_INTERNAL_BASE ?? API_BASE).replace(/\/$/, '');

/** A slow or absent API must never hold up the page; the default is fine. */
const LOOKUP_TIMEOUT_MS = 1200;

/**
 * The property's brand for this request, resolved before any HTML is sent so
 * the first paint already carries its name and colours. Falls back to Suave's
 * own theme on the platform host, an unknown host, or any API failure.
 *
 * Cached per request: the layout and its metadata both ask.
 */
export const resolveBrand = cache(async (host: string): Promise<Branding> => {
  if (isPlatformHostFor(host)) return SUAVE_BRAND;
  try {
    // The visitor's address, passed on: without it every page render reaches
    // the API from this server's one address and shares one rate-limit bucket.
    const forwarded = headers().get('x-forwarded-for');
    const res = await fetch(`${SERVER_API_BASE}/branding/${encodeURIComponent(brandKeyFromHost(host))}`, {
      cache: 'no-store',
      headers: forwarded ? { 'x-forwarded-for': forwarded } : undefined,
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    });
    if (!res.ok) return SUAVE_BRAND;
    return (await res.json()) as Branding;
  } catch {
    return SUAVE_BRAND;
  }
});
