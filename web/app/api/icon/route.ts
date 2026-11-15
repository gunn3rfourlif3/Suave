import { NextRequest } from 'next/server';
import { isPlatformHostFor } from '@/lib/brand-shared';
import { resolveBrand } from '@/lib/brand-server';
import { sealSvg } from '@/components/seal';

/**
 * Per-host tab icon. A static favicon would put Suave's seal in every
 * property's browser tab; a property gets its own mark, or a square tile in its
 * own colours with its initial, and only Suave's hosts get the seal.
 * Adapted from PMS0.3 web-admin/app/api/icon/route.ts.
 */
export const dynamic = 'force-dynamic';

const xmlEscape = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A colour from the branding record is property-controlled; accept only plain hex. */
const hex = (v: unknown, fallback: string) =>
  typeof v === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(v) ? v : fallback;

function initialOf(name: string): string {
  return ((name || '').match(/[\p{L}\p{N}]/u)?.[0] ?? 'S').toUpperCase();
}

/** Square, like everything else in the brand. One text node stays legible at 16px. */
function tileSvg(letter: string, bg: string, fg: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32">` +
    `<rect width="32" height="32" fill="${bg}"/>` +
    `<text x="16" y="17" text-anchor="middle" dominant-baseline="central" font-family="'Cormorant Garamond',Georgia,serif"` +
    ` font-size="24" font-weight="500" fill="${fg}">${xmlEscape(letter)}</text></svg>`;
}

const svg = (body: string) =>
  new Response(body, {
    headers: {
      'Content-Type': 'image/svg+xml',
      // Short and per host: a property that changes its colours should see it
      // the same day, and a shared cache must never hand one host's icon to another.
      'Cache-Control': 'private, max-age=3600',
      Vary: 'Host',
    },
  });

export async function GET(req: NextRequest) {
  const host = req.headers.get('host') ?? '';
  if (isPlatformHostFor(host)) return svg(sealSvg(32, '#1F2A24'));

  const brand = await resolveBrand(host);
  if (brand.slug === 'default') return svg(sealSvg(32, '#1F2A24'));

  const mark = brand.logo.markUrl?.trim();
  // A property-supplied URL we would redirect to from our own origin: https or
  // same-origin only, never whatever was typed into a settings field.
  if (mark && (/^https:\/\//i.test(mark) || /^\/(?!\/)/.test(mark))) {
    return Response.redirect(new URL(mark, req.nextUrl.origin), 302);
  }
  return svg(tileSvg(initialOf(brand.name), hex(brand.colors.brand, '#1F2A24'), hex(brand.colors.onBrand, '#F2EDE4')));
}
