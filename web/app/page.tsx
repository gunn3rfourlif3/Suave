'use client';
import { useEffect, useState } from 'react';
import { api, Me } from '@/lib/api';
import { useBrand } from '@/components/brand-provider';

/** Johannesburg time, so the greeting is right wherever the browser thinks it is. */
function greeting(now = new Date()): string {
  const hour = Number(
    new Intl.DateTimeFormat('en-ZA', { hour: 'numeric', hourCycle: 'h23', timeZone: 'Africa/Johannesburg' }).format(now),
  );
  return hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
}

const firstName = (me: Me | null) => (me?.name ?? '').trim().split(/\s+/)[0] || '';

/**
 * Today. The full screen (KPI tiles, the week of rooms, guest moments) arrives
 * with guests on Day 8; until then this is the greeting and the date, so a
 * signed-in user lands somewhere true rather than on a mock-up of numbers.
 */
export default function TodayPage() {
  const brand = useBrand();
  const [me, setMe] = useState<Me | null>(null);
  useEffect(() => { api.me().then(setMe).catch(() => {}); }, []);

  const date = new Intl.DateTimeFormat('en-ZA', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Johannesburg',
  }).format(new Date());
  const name = firstName(me);

  return (
    <div className="max-w-6xl">
      <p className="text-xs uppercase tracking-[0.2em] text-muted">{date}</p>
      <h1 className="mt-3 font-display text-5xl font-light leading-tight text-ink">
        {greeting()}{name ? <>, <em>{name}</em></> : null}.
      </h1>
      <p className="mt-4 max-w-xl text-[15px] leading-relaxed text-muted">
        {brand.name} is ready. Rooms, rates and reservations come next; this page fills with the day&rsquo;s
        arrivals, departures and guests as they do.
      </p>
    </div>
  );
}
