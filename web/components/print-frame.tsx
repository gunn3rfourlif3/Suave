'use client';
import { useEffect, useRef, useState } from 'react';
import { Button, Notice } from './ui';

/**
 * Shows a document the API rendered (the same HTML the guest is emailed) and
 * prints it. The document sits in a sandboxed frame without scripts, so its
 * styles cannot touch the app's, and nothing in it can run even if escaping
 * ever failed upstream.
 */
export default function PrintFrame({ load }: { load: () => Promise<{ html: string; title: string }> }) {
  const [doc, setDoc] = useState<{ html: string; title: string } | null>(null);
  const [err, setErr] = useState('');
  const frame = useRef<HTMLIFrameElement>(null);

  useEffect(() => { load().then(setDoc).catch((e) => setErr(e.message)); }, [load]);
  useEffect(() => { if (doc) document.title = doc.title; }, [doc]);

  const fit = () => {
    const f = frame.current;
    const h = f?.contentDocument?.documentElement?.scrollHeight;
    if (f && h) f.style.height = `${h + 8}px`;
  };

  return (
    <div className="min-h-screen bg-bg">
      <div className="flex items-center justify-between gap-4 px-page py-5 print:hidden">
        <button type="button" onClick={() => window.close()} className="text-[13px] uppercase tracking-[0.16em] text-muted hover:text-ink">Close</button>
        <Button disabled={!doc} onClick={() => frame.current?.contentWindow?.print()}>Print</Button>
      </div>
      {err && <div className="px-page"><Notice>{err}</Notice></div>}
      {doc && (
        <iframe ref={frame} title={doc.title} srcDoc={doc.html} onLoad={fit}
          sandbox="allow-same-origin allow-modals" className="block w-full border-0" style={{ minHeight: '80vh' }} />
      )}
    </div>
  );
}
