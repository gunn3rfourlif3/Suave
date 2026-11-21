'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, auth, claims } from '@/lib/api';
import { useBrand } from './brand-provider';
import Seal from './seal';
import SessionKeeper from './session-keeper';

/**
 * Each plan day adds its screen here as it lands, so the bar never offers a
 * link to a page that does not exist yet.
 */
const NAV: { href: string; label: string }[] = [
  { href: '/', label: 'Today' },
  { href: '/calendar', label: 'Calendar' },
  { href: '/guests', label: 'Guests' },
  { href: '/properties', label: 'Properties' },
  { href: '/rates', label: 'Rates' },
];

/** Pages that render without a session and without the top bar. */
const PUBLIC_PREFIXES = ['/login', '/pay'];
/** Pages for a signed-in user that render without the top bar: printable documents. */
const BARE_PREFIXES = ['/print'];

export default function Shell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? '/';
  const router = useRouter();
  const brand = useBrand();
  const isPublic = PUBLIC_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
  // Unknown until mounted: the token lives in localStorage, which the server
  // cannot see, so deciding during SSR would flash the wrong state.
  const [signedIn, setSignedIn] = useState<boolean | null>(null);

  useEffect(() => {
    const has = !!auth.get();
    setSignedIn(has);
    if (!has && !isPublic) router.replace('/login');
  }, [isPublic, pathname, router]);

  if (isPublic) return <>{children}</>;
  if (!signedIn) return <div className="min-h-screen bg-bg" />;
  if (BARE_PREFIXES.some((p) => pathname.startsWith(`${p}/`))) return <>{children}</>;

  const actor = claims()?.act;
  const signOut = async () => {
    await api.logout().catch(() => {});
    window.location.href = '/login';
  };

  return (
    <div className="min-h-screen bg-bg text-ink">
      <header className="bg-brand text-onbrand">
        <div className="flex h-bar items-center gap-10 px-page">
          <Link href="/" className="flex items-center gap-3" aria-label={`${brand.name}, Today`}>
            {brand.logo.inverseUrl ? (
              <img src={brand.logo.inverseUrl} alt={brand.name} className="h-9 w-auto" />
            ) : (
              <>
                <Seal size={40} />
                <span className="font-display text-2xl font-light uppercase tracking-wordmark">{brand.logo.text}</span>
              </>
            )}
          </Link>
          <nav aria-label="Main" className="flex h-full items-stretch gap-8">
            {NAV.map((item) => {
              const active = item.href === '/' ? pathname === '/' : pathname.startsWith(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? 'page' : undefined}
                  className={`flex items-center border-b-2 pt-[2px] text-[13px] uppercase tracking-[0.16em] transition ${
                    active ? 'border-brass text-onbrand' : 'border-transparent text-mist hover:text-sand'
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>
          <div className="ml-auto flex items-center gap-6 text-[13px]">
            <button type="button" onClick={signOut} className="uppercase tracking-[0.16em] text-mist hover:text-sand">
              Sign out
            </button>
          </div>
        </div>
        {actor && (
          <div className="border-t border-white/10 bg-clay px-page py-2 text-[13px] text-bone">
            Viewing {brand.name} as platform support ({actor.email}). Everything you do here is recorded.
          </div>
        )}
      </header>
      <main className="px-page py-page">{children}</main>
      <SessionKeeper />
    </div>
  );
}
