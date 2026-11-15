'use client';
import { createContext, useContext, useEffect, useState } from 'react';
import { Branding, SUAVE_BRAND, applyTheme, brandKey, fetchBranding, isPlatformHost } from '@/lib/branding';

const BrandContext = createContext<Branding>(SUAVE_BRAND);
export const useBrand = () => useContext(BrandContext);

/**
 * `initial` is resolved on the server from the request's Host header, so the
 * first HTML already carries the right brand. The client fetch afterwards only
 * catches a theme edited since that render.
 */
export default function BrandProvider({ initial, children }: { initial: Branding; children: React.ReactNode }) {
  const [brand, setBrand] = useState<Branding>(initial);

  useEffect(() => {
    let alive = true;
    applyTheme(initial);
    if (isPlatformHost()) return;
    fetchBranding(brandKey())
      .then((b) => { if (alive) { applyTheme(b); setBrand(b); } })
      .catch(() => { /* keep the server's brand */ });
    return () => { alive = false; };
  }, [initial]);

  return <BrandContext.Provider value={brand}>{children}</BrandContext.Provider>;
}
