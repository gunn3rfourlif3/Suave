/**
 * Pure rules for room types, kept free of Nest and TypeORM so they can be unit
 * tested and reused by the quote service (Day 5) and the booking site (Day 14).
 */

export const BED_TYPES = ['king', 'queen', 'double', 'single', 'twin', 'bunk', 'sofa_bed', 'cot'] as const;
export type BedType = (typeof BED_TYPES)[number];

export interface Bed {
  type: BedType;
  count: number;
}

/**
 * How many people one bed of each type sleeps. "twin" means one single of a
 * twin pair (rooms list "twin x 2"); a cot is for an infant and does not count
 * towards the adult or child capacity a guest is quoted on.
 */
export const BED_SLEEPS: Record<BedType, number> = {
  king: 2,
  queen: 2,
  double: 2,
  single: 1,
  twin: 1,
  bunk: 2,
  sofa_bed: 2,
  cot: 0,
};

export const BED_LABELS: Record<BedType, string> = {
  king: 'King',
  queen: 'Queen',
  double: 'Double',
  single: 'Single',
  twin: 'Twin',
  bunk: 'Bunk',
  sofa_bed: 'Sleeper couch',
  cot: 'Cot',
};

export const MAX_OCCUPANCY = 30;
export const MAX_AMENITIES = 40;
export const MAX_AMENITY_LENGTH = 60;

/** Merge repeated bed types and drop zero counts, so "king, king" reads "king x 2". */
export function normaliseBeds(beds: Bed[] | undefined | null): Bed[] {
  const counts = new Map<BedType, number>();
  for (const b of beds ?? []) {
    if (!b || !BED_TYPES.includes(b.type)) continue;
    const n = Math.trunc(Number(b.count));
    if (!Number.isFinite(n) || n <= 0) continue;
    counts.set(b.type, (counts.get(b.type) ?? 0) + n);
  }
  return BED_TYPES.filter((t) => counts.has(t)).map((type) => ({ type, count: counts.get(type)! }));
}

/** How many guests the beds sleep, cots excluded. */
export function bedsSleep(beds: Bed[]): number {
  return normaliseBeds(beds).reduce((sum, b) => sum + BED_SLEEPS[b.type] * b.count, 0);
}

/** "1 King, 2 Twin" — for lists, emails and the booking site. */
export function describeBeds(beds: Bed[]): string {
  return normaliseBeds(beds)
    .map((b) => `${b.count} ${BED_LABELS[b.type]}`)
    .join(', ');
}

/**
 * Trim, drop empties and de-duplicate case-insensitively, keeping the first
 * spelling: "Wi-Fi" and "wi-fi" are one amenity, and a list of forty is
 * already longer than any guest reads.
 */
export function normaliseAmenities(list: string[] | undefined | null): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of list ?? []) {
    const a = String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_AMENITY_LENGTH);
    if (!a) continue;
    const key = a.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(a);
  }
  return out.slice(0, MAX_AMENITIES);
}

export interface OccupancyInput {
  maxOccupancy: number;
  maxAdults?: number | null;
  maxChildren?: number | null;
  beds: Bed[];
}

/**
 * Problems a person must fix before the room type can be saved. Returned as
 * sentences because they are shown as-is on the form.
 *
 * The beds must sleep at least the adult cap: selling four adults into a room
 * with one king is a complaint waiting to happen. Occupancy above what the
 * beds sleep is allowed (children on a sleeper couch the owner did not list),
 * but adults are not.
 */
export function occupancyProblems(i: OccupancyInput): string[] {
  const problems: string[] = [];
  const max = Number(i.maxOccupancy);
  if (!Number.isInteger(max) || max < 1 || max > MAX_OCCUPANCY) {
    problems.push(`Maximum occupancy must be a whole number from 1 to ${MAX_OCCUPANCY}.`);
    return problems;
  }
  if (i.maxAdults != null && i.maxAdults > max) problems.push('Maximum adults cannot exceed maximum occupancy.');
  if (i.maxChildren != null && i.maxChildren > max) problems.push('Maximum children cannot exceed maximum occupancy.');
  const beds = normaliseBeds(i.beds);
  if (beds.length === 0) {
    problems.push('Add at least one bed.');
  } else {
    const sleeps = bedsSleep(beds);
    const adults = i.maxAdults ?? max;
    if (sleeps < adults) {
      problems.push(`The beds sleep ${sleeps}, fewer than the ${adults} adult${adults === 1 ? '' : 's'} this room would be sold for.`);
    }
  }
  return problems;
}
