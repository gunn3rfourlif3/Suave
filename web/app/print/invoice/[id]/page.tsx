'use client';
import { useCallback } from 'react';
import PrintFrame from '@/components/print-frame';
import { billing } from '@/lib/billing';

export default function PrintInvoice({ params }: { params: { id: string } }) {
  const load = useCallback(
    () => billing.invoice(params.id).then((r) => ({ html: r.html, title: `${r.invoice.title} ${r.invoice.number}` })),
    [params.id],
  );
  return <PrintFrame load={load} />;
}
