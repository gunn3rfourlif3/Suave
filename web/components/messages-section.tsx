'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { CHANNEL_LABELS, GuestChannel, Message, messaging } from '@/lib/messaging';

const when = (iso: string) =>
  new Intl.DateTimeFormat('en-ZA', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Africa/Johannesburg' }).format(new Date(iso));

/** What has been said about this stay, newest first, with a way into the guest's thread. */
export default function MessagesSection({ reservationId, hasGuest }: { reservationId: string; hasGuest: boolean }) {
  const [msgs, setMsgs] = useState<Message[] | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => { messaging.forReservation(reservationId).then((r) => setMsgs(r.messages)).catch((e) => setErr(e.message)); }, [reservationId]);

  return (
    <section>
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-[11px] uppercase tracking-[0.18em] text-muted">Messages</h3>
        {hasGuest && <Link href={`/inbox?reservation=${reservationId}`} className="text-[11px] uppercase tracking-[0.16em] text-muted underline-offset-4 hover:text-ink hover:underline">Message the guest</Link>}
      </div>
      {err && <p className="mt-2 text-sm text-danger">{err}</p>}
      {msgs && msgs.length === 0 && <p className="mt-2 text-sm text-muted">Nothing sent or received for this stay yet.</p>}
      <ul className="mt-2 divide-y divide-line border-t border-line text-sm">
        {msgs?.slice(0, 6).map((m) => (
          <li key={m.id} className="py-2">
            <span className="text-muted">{when(m.sentAt ?? m.createdAt)}</span>{' '}
            {m.direction === 'in' ? 'Guest wrote' : m.direction === 'note' ? 'Note' : m.automation ? m.templateName ?? 'Automatic message' : m.subject ?? 'Message'}
            {m.channel && m.channel !== 'note' ? <span className="text-muted"> · {CHANNEL_LABELS[m.channel as GuestChannel]}</span> : null}
            {m.status === 'failed' && <span className="text-danger"> · not delivered</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
