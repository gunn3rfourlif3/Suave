import { ValueTransformer } from 'typeorm';

/**
 * bigint cents <-> number. pg returns bigint as a string to avoid precision
 * loss; amounts in cents stay far below 2^53 (R90 trillion), so a number is
 * safe and keeps arithmetic honest. Refuses anything that is not a whole,
 * safe integer rather than rounding it.
 */
export const centsTransformer: ValueTransformer = {
  to: (v: number | null | undefined) => {
    if (v === null || v === undefined) return v;
    if (!Number.isSafeInteger(v)) throw new Error(`Amount must be whole cents, got ${v}`);
    return v;
  },
  from: (v: string | null) => (v === null ? null : Number(v)),
};
