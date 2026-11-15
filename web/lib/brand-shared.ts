// Brand resolution shared by SERVER and CLIENT code.
//
// Adapted from PMS0.3 web-admin/lib/brand-shared.ts (see PLATFORM_SYNC.md).
//
// This file must NOT be marked 'use client': the root layout (a server
// component) imports it to resolve the brand from the request's Host header.
// Without that, the server render falls back to the default and Next bakes one
// brand into the HTML for every host.

export interface Branding {
  name: string;
  slug: string;
  tagline?: string;
  /**
   * `markUrl` is a SQUARE mark for the tab icon; imageUrl is wide, and
   * inverseUrl is the wide mark drawn for a dark (Cypress) surface.
   */
  logo: { text: string; imageUrl?: string; inverseUrl?: string; markUrl?: string };
  colors: {
    brand: string; onBrand: string; tint: string; accent: string;
    ink: string; muted: string; line: string; bg: string; card: string;
    danger: string; dangerBg: string; success: string;
  };
  font: { family: string; headingFamily: string; webUrl?: string };
  contact: { email?: string; phone?: string; website?: string; address?: string };
}

/** Which property localhost and bare IPs render as in development. */
export const VENDOR_SLUG = process.env.NEXT_PUBLIC_VENDOR_SLUG ?? 'kloof-house';

/**
 * Suave's own domain. The apex and its app labels are Suave itself, and
 * `<slug>.<domain>` is a property on a Suave subdomain.
 */
export const PLATFORM_DOMAIN = (process.env.NEXT_PUBLIC_PLATFORM_DOMAIN ?? 'suave.test').toLowerCase();

/**
 * Must match APP_LABELS in src/modules/hosts/host-name.ts. If the two disagree,
 * a host is issued a certificate for one property and renders another's brand.
 */
const APP_LABELS = new Set(['app', 'api', 'book', 'www']);

/**
 * The API's parser refuses to treat `app.co.za` as the label `app` in front of
 * `co.za`. Repeated here (a short list, same as the API's) so both sides agree
 * on every host rather than only the common ones.
 */
const PUBLIC_SUFFIXES = new Set([
  'co.za', 'org.za', 'net.za', 'web.za', 'gov.za', 'ac.za',
  'co.uk', 'org.uk', 'com.au', 'co.nz', 'co.ke', 'co.bw', 'co.zw',
]);

/**
 * The key the public branding endpoint understands, from a hostname alone (no
 * `window`, so it works during SSR):
 *
 *   localhost, 127.0.0.1       -> VENDOR_SLUG
 *   app.kloofhouse.co.za       -> kloofhouse.co.za   (matched on custom_domain)
 *   kloof-house.suave.test     -> kloof-house        (matched on slug)
 *   book.kloof-house.suave.test-> kloof-house
 *   suave.test, app.suave.test -> suave.test         (the platform itself)
 */
export function brandKeyFromHost(rawHost: string): string {
  const host = (rawHost || '').trim().toLowerCase().split(':')[0].replace(/\.$/, '');
  if (!host || host === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.startsWith('[')) {
    return VENDOR_SLUG;
  }
  const labels = host.split('.');
  const remainder = labels.slice(1).join('.');
  const strippable =
    labels.length > 2 &&
    APP_LABELS.has(labels[0]) &&
    !PUBLIC_SUFFIXES.has(remainder) &&
    remainder.split('.').length >= 2;
  const base = strippable ? remainder : host;

  const suffix = `.${PLATFORM_DOMAIN}`;
  if (base.endsWith(suffix)) {
    const slug = base.slice(0, -suffix.length);
    // One label only: `a.b.suave.test` is not a property, so it gets Suave.
    return slug && !slug.includes('.') ? slug : PLATFORM_DOMAIN;
  }
  return base;
}

/** True when the host is Suave itself rather than a property. */
export function isPlatformHostFor(rawHost: string): boolean {
  return brandKeyFromHost(rawHost) === PLATFORM_DOMAIN;
}

/**
 * "Seal in Cypress". Kept identical to DEFAULT_BRANDING in
 * src/modules/branding/branding.types.ts, so the first server paint and the
 * API's merged theme agree and nothing flickers when the fetch lands.
 */
export const SUAVE_BRAND: Branding = {
  name: 'Suave',
  slug: 'default',
  tagline: 'Hospitality, quietly run.',
  logo: { text: 'SUAVE' },
  colors: {
    brand: '#1F2A24', onBrand: '#F2EDE4', tint: '#EADBC1', accent: '#B08D57',
    ink: '#1F2A24', muted: '#5E625B', line: '#E3DACB', bg: '#F2EDE4', card: '#FBF8F3',
    danger: '#8C3B2E', dangerBg: '#F5E4DF', success: '#2F6B4A',
  },
  font: { family: 'Jost', headingFamily: 'Cormorant Garamond' },
  contact: {},
};

/**
 * Best brand for a host, known synchronously on the server (no API call).
 * A property's own name and colours arrive with the client fetch; until then
 * it renders in Suave's palette, which every property starts from anyway.
 */
export function brandForHost(_rawHost: string): Branding {
  return SUAVE_BRAND;
}
