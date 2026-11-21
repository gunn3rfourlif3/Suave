'use client';
import { useCallback } from 'react';
import PrintFrame from '@/components/print-frame';
import { billing } from '@/lib/billing';

export default function PrintReceipt({ params }: { params: { id: string } }) {
  const load = useCallback(
    () => billing.receipt(params.id).then((r) => ({ html: r.html, title: `${r.receipt.title} ${r.receipt.number}` })),
    [params.id],
  );
  return <PrintFrame load={load} />;
}
