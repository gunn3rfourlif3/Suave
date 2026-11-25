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
const DESK = ['vendor_owner', 'manager', 'front_desk'];
const NAV: { href: string; label: string; roles?: string[] }[] = [
  { href: '/', label: 'Today', roles: DESK },
  { href: '/calendar', label: 'Calendar', roles: DESK },
  { href: '/guests', label: 'Guests', roles: DESK },
  { href: '/inbox', label: 'Inbox', roles: DESK },
  { href: '/housekeeping', label: 'Housekeeping' },
  { href: '/maintenance', label: 'Maintenance' },
  { href: '/properties', label: 'Properties' },
  { href: '/rates', label: 'Rates', roles: DESK },
];

/**
 * The links this person's roles can open: a housekeeper is not shown a Today
 * screen the API would refuse them. Someone with none of the staff roles (a
 * platform admin outside a property) sees everything, as before.
 */
function navFor(roles: string[]) {
  const mine = NAV.filter((i) => !i.roles || roles.some((r) => i.roles!.includes(r)));
  return mine.length && roles.some((r) => [...DESK, 'housekeeping', 'maintenance'].includes(r)) ? mine : NAV;
}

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
    // Home for housekeeping and maintenance is their board, not Today.
    if (has && pathname === '/' && navFor(claims()?.roles ?? [])[0]?.href !== '/') router.replace('/housekeeping');
  }, [isPublic, pathname, router]);

  if (isPublic) return <>{children}</>;
  if (!signedIn) return <div className="min-h-screen bg-bg" />;
  if (BARE_PREFIXES.some((p) => pathname.startsWith(`${p}/`))) return <>{children}</>;

  const actor = claims()?.act;
  const nav = navFor(claims()?.roles ?? []);
  const signOut = async () => {
    await api.logout().catch(() => {});
    window.location.href = '/login';
  };

  return (
    <div className="min-h-screen bg-bg text-ink">
      <header className="bg-brand text-onbrand">
        <div className="flex h-bar items-center gap-6 px-4 sm:gap-10 sm:px-page">
          <Link href={nav[0].href} className="flex shrink-0 items-center gap-3" aria-label={`${brand.name}, ${nav[0].label}`}>
            {brand.logo.inverseUrl ? (
              <img src={brand.logo.inverseUrl} alt={brand.name} className="h-9 w-auto" />
            ) : (
              <>
                <Seal size={40} />
                <span className="hidden font-display text-2xl font-light uppercase tracking-wordmark sm:inline">{brand.logo.text}</span>
              </>
            )}
          </Link>
          <nav aria-label="Main" className="flex h-full min-w-0 items-stretch gap-8 overflow-x-auto whitespace-nowrap">
            {nav.map((item) => {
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
          <div className="ml-auto flex shrink-0 items-center gap-6 text-[13px]">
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
      {/* 44px is the desktop page padding; a phone on the housekeeping trolley needs the width. */}
      <main className="px-4 py-6 sm:px-page sm:py-page">{children}</main>
      <SessionKeeper />
    </div>
  );
}
