'use client';
import type { ButtonHTMLAttributes, ReactNode } from 'react';

type Variant = 'primary' | 'quiet';

export function Button({
  variant = 'primary', loading, className = '', children, disabled, ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; loading?: boolean }) {
  const look =
    variant === 'primary'
      ? 'bg-brand text-onbrand hover:opacity-90'
      : 'border border-line bg-card text-ink hover:border-ink';
  return (
    <button
      {...rest}
      disabled={disabled || loading}
      className={`inline-flex items-center justify-center px-5 py-3 text-xs font-medium uppercase tracking-[0.18em] transition disabled:cursor-not-allowed disabled:opacity-50 ${look} ${className}`}
    >
      {loading ? 'One moment…' : children}
    </button>
  );
}

export function Field({ label, hint, htmlFor, children }: { label: string; hint?: string; htmlFor: string; children: ReactNode }) {
  return (
    <div className="space-y-2">
      <label htmlFor={htmlFor} className="block text-[11px] font-medium uppercase tracking-[0.18em] text-muted">{label}</label>
      {children}
      {hint && <p className="text-xs leading-relaxed text-muted">{hint}</p>}
    </div>
  );
}

export function Notice({ tone = 'danger', children }: { tone?: 'danger' | 'info'; children: ReactNode }) {
  const look = tone === 'danger' ? 'border-danger bg-dangerbg text-danger' : 'border-line bg-tint text-ink';
  return <div role={tone === 'danger' ? 'alert' : 'status'} className={`border px-4 py-3 text-sm ${look}`}>{children}</div>;
}
