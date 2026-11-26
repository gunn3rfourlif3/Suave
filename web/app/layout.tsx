import './globals.css';
// Self-hosted from npm rather than a font CDN: no request to a third party on
// every page load, and nothing blocking first paint (PMS0.3 learned that one
// on its marketing site).
import '@fontsource/cormorant-garamond/300.css';
import '@fontsource/cormorant-garamond/300-italic.css';
import '@fontsource/cormorant-garamond/400.css';
import '@fontsource/cormorant-garamond/500.css';
import '@fontsource/jost/300.css';
import '@fontsource/jost/400.css';
import '@fontsource/jost/500.css';
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import BrandProvider from '@/components/brand-provider';
import Shell from '@/components/shell';
import { resolveBrand } from '@/lib/brand-server';

export async function generateMetadata(): Promise<Metadata> {
  const brand = await resolveBrand(headers().get('host') ?? '');
  if (headers().get('x-suave-surface') === 'booking') {
    // The guest's site is the property's own: its name alone, and findable.
    return {
      title: `${brand.name} · Book direct`,
      description: brand.tagline || `Book your stay at ${brand.name} directly.`,
      icons: { icon: [{ url: '/api/icon', type: 'image/svg+xml' }], apple: '/api/icon' },
      robots: { index: true, follow: true },
    };
  }
  const title = brand.slug === 'default' ? 'Suave' : `${brand.name} · Suave`;
  return {
    title,
    description: `${brand.name}: reservations, guests, housekeeping and the books, in one quiet place.`,
    applicationName: brand.name,
    // Resolved per host by app/api/icon, so a property's tab never shows
    // another property's mark.
    icons: { icon: [{ url: '/api/icon', type: 'image/svg+xml' }], apple: '/api/icon' },
    robots: { index: false, follow: false },
  };
}

// The brand depends on the request's Host header. Static prerendering would
// bake one host's brand into the HTML served to every host, which cost Locare
// an afternoon that looked like a caching bug. Keep this dynamic.
export const dynamic = 'force-dynamic';

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const brand = await resolveBrand(headers().get('host') ?? '');
  // Set by middleware.ts on a guest-facing host: the booking site, never the back office.
  const guest = headers().get('x-suave-surface') === 'booking';
  return (
    <html lang="en-ZA">
      <body>
        <BrandProvider initial={brand}>
          <Shell guest={guest}>{children}</Shell>
        </BrandProvider>
      </body>
    </html>
  );
}
