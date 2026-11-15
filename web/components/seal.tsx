/**
 * Suave's seal. Geometry is fixed by the brand ("Seal in Cypress") and lives in
 * one place so the top bar, the sign-in page and the tab icon cannot drift
 * apart. Drawn for a Cypress ground: the S is Bone and would vanish on Bone.
 */
export const SEAL_PATHS = {
  ticks: 'M60 6V16 M60 104V114 M6 60H16 M104 60H114',
  s: 'M78 28H60A16 16 0 0 0 60 60A16 16 0 0 1 60 92H42',
};

export function sealSvg(size = 120, ground?: string): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width="${size}" height="${size}">` +
    (ground ? `<rect width="120" height="120" fill="${ground}"/>` : '') +
    `<g fill="none" stroke="#B08D57"><circle cx="60" cy="60" r="54" stroke-width="2"/>` +
    `<circle cx="60" cy="60" r="49" stroke-width="1"/><path d="${SEAL_PATHS.ticks}" stroke-width="2"/></g>` +
    `<path d="${SEAL_PATHS.s}" fill="none" stroke="#F2EDE4" stroke-width="3"/></svg>`
  );
}

export default function Seal({ size = 40, className }: { size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 120 120" width={size} height={size} className={className} aria-hidden focusable="false">
      <g fill="none" stroke="#B08D57">
        <circle cx="60" cy="60" r="54" strokeWidth="2" />
        <circle cx="60" cy="60" r="49" strokeWidth="1" />
        <path d={SEAL_PATHS.ticks} strokeWidth="2" />
      </g>
      <path d={SEAL_PATHS.s} fill="none" stroke="#F2EDE4" strokeWidth="3" />
    </svg>
  );
}
