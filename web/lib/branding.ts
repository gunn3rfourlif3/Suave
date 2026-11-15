'use client';

// Host parsing and the default theme live in ./brand-shared (no 'use client')
// so the root layout can use them during SSR. This module keeps the
// browser-only helpers. Adapted from PMS0.3 web-admin/lib/branding.ts.
export type { Branding } from './brand-shared';
export { VENDOR_SLUG, PLATFORM_DOMAIN, SUAVE_BRAND, brandKeyFromHost, isPlatformHostFor } from './brand-shared';

import { Branding, VENDOR_SLUG, PLATFORM_DOMAIN, brandKeyFromHost } from './brand-shared';
import { API_BASE } from './config';

export function brandKey(): string {
  const host = typeof window !== 'undefined' && window.location ? window.location.hostname : '';
  return host ? brandKeyFromHost(host) : VENDOR_SLUG;
}

export function isPlatformHost(): boolean {
  return brandKey() === PLATFORM_DOMAIN;
}

export async function fetchBranding(key: string): Promise<Branding> {
  const res = await fetch(`${API_BASE}/branding/${encodeURIComponent(key)}`);
  if (!res.ok) throw new Error(`branding ${res.status}`);
  return res.json();
}

const UI_STACK = '"Jost", -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
const DISPLAY_STACK = '"Cormorant Garamond", Georgia, "Times New Roman", serif';

/** Push a resolved theme into the CSS variables the Tailwind tokens read. */
export function applyTheme(b: Branding) {
  if (typeof document === 'undefined') return;
  const r = document.documentElement.style;
  const c = b.colors;
  r.setProperty('--brand', c.brand);
  r.setProperty('--onbrand', c.onBrand);
  r.setProperty('--tint', c.tint);
  r.setProperty('--accent', c.accent);
  r.setProperty('--ink', c.ink);
  r.setProperty('--muted', c.muted);
  r.setProperty('--line', c.line);
  r.setProperty('--bg', c.bg);
  r.setProperty('--card', c.card);
  r.setProperty('--danger', c.danger);
  r.setProperty('--dangerbg', c.dangerBg);
  r.setProperty('--success', c.success);

  // 'System' and Suave's own faces keep the bundled stacks; anything else is a
  // property's choice and is put in front of them.
  const own = (f?: string) => !f || f === 'System' || f === 'Jost' || f === 'Cormorant Garamond';
  r.setProperty('--font', own(b.font.family) ? UI_STACK : `"${b.font.family}", ${UI_STACK}`);
  r.setProperty(
    '--font-display',
    own(b.font.headingFamily) ? DISPLAY_STACK : `"${b.font.headingFamily}", ${DISPLAY_STACK}`,
  );

  if (b.font.webUrl && /^https:\/\//.test(b.font.webUrl) && !document.getElementById('brand-font')) {
    const link = document.createElement('link');
    link.id = 'brand-font'; link.rel = 'stylesheet'; link.href = b.font.webUrl;
    document.head.appendChild(link);
  }
}
