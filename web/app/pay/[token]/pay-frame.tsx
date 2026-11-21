'use client';
import Seal from '@/components/seal';

/** The guest-facing frame: no app bar, no session, the property's name in the seal's place. */
export default function PayFrame({ property, children }: { property?: string; children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-bg text-ink">
      <header className="bg-brand text-onbrand">
        <div className="mx-auto flex h-bar max-w-xl items-center gap-3 px-4">
          <Seal size={36} />
          <span className="font-display text-xl font-light uppercase tracking-wordmark">{property ?? ''}</span>
        </div>
      </header>
      <main className="mx-auto max-w-xl px-4 py-10">{children}</main>
    </div>
  );
}
