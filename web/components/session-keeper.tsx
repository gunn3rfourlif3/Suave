'use client';
import { useEffect, useRef, useState } from 'react';
import { api, auth } from '@/lib/api';
import { Button } from './ui';

/**
 * The API session is short and idle-based (SESSION_IDLE_MINUTES): it only
 * slides when the client calls /auth/refresh. So genuine activity refreshes it,
 * throttled, and background polling never does. Past the idle window the tab
 * signs itself out rather than leaving a dead session on a front-desk screen.
 * Adapted from PMS0.3 web-admin/components/idle-timeout.tsx.
 */
const IDLE_MIN = Math.max(1, Number(process.env.NEXT_PUBLIC_IDLE_TIMEOUT_MINUTES ?? 10));
const IDLE_MS = IDLE_MIN * 60_000;
const WARN_MS = Math.min(60_000, Math.floor(IDLE_MS / 3));
const REFRESH_EVERY = Math.floor(IDLE_MS / 2);
const EVENTS = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll'] as const;

export default function SessionKeeper() {
  const [remaining, setRemaining] = useState<number | null>(null);
  const lastActive = useRef(Date.now());
  const lastRefresh = useRef(Date.now());
  const warning = useRef(false);

  const refresh = () => {
    lastRefresh.current = Date.now();
    api.refresh().then((r) => { if (r?.accessToken) auth.set(r.accessToken); }).catch(() => {});
  };

  const stay = () => {
    lastActive.current = Date.now();
    warning.current = false;
    setRemaining(null);
    refresh();
  };

  useEffect(() => {
    const mark = () => {
      // During the warning only an explicit choice counts, so a stray mouse
      // nudge cannot silently extend a session nobody is attending.
      if (warning.current) return;
      lastActive.current = Date.now();
      if (auth.get() && Date.now() - lastRefresh.current > REFRESH_EVERY) refresh();
    };
    const tick = () => {
      if (!auth.get()) return;
      const idle = Date.now() - lastActive.current;
      if (idle >= IDLE_MS) {
        api.logout().catch(() => {}).finally(() => { window.location.href = '/login'; });
        return;
      }
      if (idle >= IDLE_MS - WARN_MS) {
        warning.current = true;
        setRemaining(Math.ceil((IDLE_MS - idle) / 1000));
      }
    };
    EVENTS.forEach((e) => window.addEventListener(e, mark, { passive: true }));
    const iv = setInterval(tick, 1000);
    return () => { clearInterval(iv); EVENTS.forEach((e) => window.removeEventListener(e, mark)); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (remaining === null) return null;
  return (
    <div role="alertdialog" aria-label="Still there?" className="fixed inset-x-0 bottom-0 z-50 border-t border-line bg-card">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4 px-page py-5">
        <p className="text-sm text-ink">
          <span className="font-display text-xl italic">Still there?</span>{' '}
          For the property&rsquo;s security you&rsquo;ll be signed out in {remaining}s.
        </p>
        <Button onClick={stay}>Stay signed in</Button>
      </div>
    </div>
  );
}
