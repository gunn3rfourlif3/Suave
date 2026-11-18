'use client';
import { ReactNode, useEffect } from 'react';

/**
 * A right-hand panel over the grid, full width on a phone. Escape closes it.
 * Square, flat, one Linen rule: the brand has no shadows to lift it with.
 */
export default function Drawer({ title, kicker, onClose, children }: { title: ReactNode; kicker?: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <aside role="dialog" aria-modal="false" aria-label={typeof title === 'string' ? title : undefined}
      className="fixed inset-y-0 right-0 z-30 w-full max-w-[480px] overflow-y-auto border-l border-line bg-card">
      <div className="flex items-start justify-between gap-4 border-b border-line px-8 py-6">
        <div>
          {kicker && <p className="text-[11px] uppercase tracking-[0.18em] text-muted">{kicker}</p>}
          <h2 className="mt-1 font-display text-3xl font-light leading-tight">{title}</h2>
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className="text-2xl leading-none text-muted hover:text-ink">×</button>
      </div>
      <div className="space-y-6 px-8 py-6">{children}</div>
    </aside>
  );
}
