/**
 * Bed vocabulary for the web app. A copy of the API's
 * src/modules/properties/room-type.rules.ts, because web/ cannot import from
 * the API; test/web-beds.spec.ts fails if the two drift apart.
 */
export const BED_TYPES = ['king', 'queen', 'double', 'single', 'twin', 'bunk', 'sofa_bed', 'cot'] as const;
export type BedType = (typeof BED_TYPES)[number];
export interface Bed { type: BedType; count: number }

export const BED_SLEEPS: Record<BedType, number> = {
  king: 2, queen: 2, double: 2, single: 1, twin: 1, bunk: 2, sofa_bed: 2, cot: 0,
};

export const BED_LABELS: Record<BedType, string> = {
  king: 'King', queen: 'Queen', double: 'Double', single: 'Single', twin: 'Twin', bunk: 'Bunk',
  sofa_bed: 'Sleeper couch', cot: 'Cot',
};

export const bedsSleep = (beds: Bed[]) => beds.reduce((n, b) => n + (BED_SLEEPS[b.type] ?? 0) * (b.count || 0), 0);

export const describeBeds = (beds: Bed[]) =>
  beds.filter((b) => b.count > 0).map((b) => `${b.count} ${BED_LABELS[b.type] ?? b.type}`).join(', ');

/** Offered as one-tap chips on the room type form; anything else can be typed. */
export const SUGGESTED_AMENITIES = [
  'Wi-Fi', 'Air conditioning', 'Fireplace', 'Rain shower', 'Freestanding bath', 'Private balcony', 'Garden view',
  'Mountain view', 'Sea view', 'Vineyard view', 'Private pool', 'Kitchenette', 'Nespresso machine', 'Minibar',
  'Smart TV', 'Workspace', 'Underfloor heating', 'Backup power', 'Safe', 'Wheelchair accessible',
];
