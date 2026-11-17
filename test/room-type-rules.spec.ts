import {
  bedsSleep, describeBeds, MAX_AMENITIES, normaliseAmenities, normaliseBeds, occupancyProblems,
} from '../src/modules/properties/room-type.rules';

describe('room type rules', () => {
  describe('beds', () => {
    it('merges repeated types, drops zero and unknown, and keeps a stable order', () => {
      expect(
        normaliseBeds([
          { type: 'twin', count: 1 },
          { type: 'king', count: 1 },
          { type: 'twin', count: 1 },
          { type: 'queen', count: 0 },
          { type: 'hammock' as any, count: 2 },
        ]),
      ).toEqual([
        { type: 'king', count: 1 },
        { type: 'twin', count: 2 },
      ]);
      expect(normaliseBeds(null)).toEqual([]);
    });

    it('counts sleepers, with a cot counting for nobody', () => {
      expect(bedsSleep([{ type: 'king', count: 1 }, { type: 'twin', count: 2 }])).toBe(4);
      expect(bedsSleep([{ type: 'queen', count: 1 }, { type: 'cot', count: 1 }])).toBe(2);
      expect(bedsSleep([{ type: 'bunk', count: 1 }, { type: 'sofa_bed', count: 1 }])).toBe(4);
    });

    it('describes beds for people', () => {
      expect(describeBeds([{ type: 'sofa_bed', count: 1 }, { type: 'king', count: 1 }])).toBe('1 King, 1 Sleeper couch');
    });
  });

  describe('amenities', () => {
    it('trims, collapses spaces and de-duplicates case-insensitively, keeping the first spelling', () => {
      expect(normaliseAmenities(['  Wi-Fi ', 'wi-fi', '', 'Rain   shower', 'WI-FI'])).toEqual(['Wi-Fi', 'Rain shower']);
    });

    it('caps the list and the length of each item', () => {
      const many = Array.from({ length: MAX_AMENITIES + 10 }, (_, i) => `Amenity ${i}`);
      expect(normaliseAmenities(many)).toHaveLength(MAX_AMENITIES);
      expect(normaliseAmenities(['x'.repeat(200)])[0]).toHaveLength(60);
    });
  });

  describe('occupancy', () => {
    const queen = [{ type: 'queen' as const, count: 1 }];

    it('accepts a sensible room', () => {
      expect(occupancyProblems({ maxOccupancy: 2, maxAdults: 2, maxChildren: 0, beds: queen })).toEqual([]);
    });

    it('allows a child above what the listed beds sleep, but never an adult', () => {
      expect(occupancyProblems({ maxOccupancy: 3, maxAdults: 2, maxChildren: 1, beds: queen })).toEqual([]);
      expect(occupancyProblems({ maxOccupancy: 3, maxAdults: 3, beds: queen })).toEqual([
        'The beds sleep 2, fewer than the 3 adults this room would be sold for.',
      ]);
    });

    it('treats a missing adult cap as the occupancy cap', () => {
      expect(occupancyProblems({ maxOccupancy: 3, beds: queen })).toHaveLength(1);
    });

    it('refuses caps above occupancy, no beds, and nonsense occupancy', () => {
      expect(occupancyProblems({ maxOccupancy: 2, maxAdults: 3, maxChildren: 4, beds: [] })).toEqual([
        'Maximum adults cannot exceed maximum occupancy.',
        'Maximum children cannot exceed maximum occupancy.',
        'Add at least one bed.',
      ]);
      expect(occupancyProblems({ maxOccupancy: 0, beds: queen })).toHaveLength(1);
      expect(occupancyProblems({ maxOccupancy: 2.5, beds: queen })).toHaveLength(1);
    });
  });
});
