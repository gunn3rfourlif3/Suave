import {
  cleanSpecial, idNumberProblem, maskId, occasionDateProblem, occasionIn, occasionWithin, specialWriteProblem,
} from '../src/modules/guests/guest.rules';

describe('guest rules', () => {
  describe('occasion dates', () => {
    it('accepts real days, 29 February included', () => {
      expect(occasionDateProblem(2, 29)).toBeNull();
      expect(occasionDateProblem(12, 31, 1990)).toBeNull();
      expect(occasionDateProblem(2, 29, 2000)).toBeNull();
    });
    it('refuses days that do not exist', () => {
      expect(occasionDateProblem(4, 31)).toMatch(/does not exist/);
      expect(occasionDateProblem(2, 30)).toMatch(/does not exist/);
      expect(occasionDateProblem(13, 1)).toMatch(/Month/);
      expect(occasionDateProblem(2, 29, 1990)).toMatch(/not a leap year/);
      expect(occasionDateProblem(1, 1, 1850)).toMatch(/between 1900/);
    });
    it('celebrates a leap-day birthday on 28 February in a common year', () => {
      expect(occasionIn(2027, 2, 29)).toBe('2027-02-28');
      expect(occasionIn(2028, 2, 29)).toBe('2028-02-29');
    });
    it('finds an occasion inside a window, including one that crosses New Year', () => {
      expect(occasionWithin(11, 20, '2026-11-18', '2026-11-25')).toBe('2026-11-20');
      expect(occasionWithin(11, 26, '2026-11-18', '2026-11-25')).toBeNull();
      expect(occasionWithin(1, 2, '2026-12-29', '2027-01-04')).toBe('2027-01-02');
      expect(occasionWithin(12, 30, '2026-12-29', '2027-01-04')).toBe('2026-12-30');
      expect(occasionWithin(11, 18, '2026-11-18', '2026-11-18')).toBe('2026-11-18');
    });
  });

  describe('identity numbers', () => {
    it('shows at most the last four', () => {
      expect(maskId('8001015009087')).toBe('•••• 9087');
      expect(maskId(' A1 234 567 ')).toBe('•••• 4567');
      expect(maskId('')).toBe('');
      expect(maskId(null)).toBe('');
    });
    it('checks a South African ID number for shape, date of birth and check digit', () => {
      expect(idNumberProblem('sa_id', '8001015009087')).toBeNull();
      expect(idNumberProblem('sa_id', '800101 5009 087')).toBeNull();
      expect(idNumberProblem('sa_id', '8001015009088')).toMatch(/check digit/);
      expect(idNumberProblem('sa_id', '8013015009087')).toMatch(/date of birth/);
      expect(idNumberProblem('sa_id', '80010150090')).toMatch(/13 digits/);
    });
    it('checks other documents for shape only', () => {
      expect(idNumberProblem('passport', 'A12345678')).toBeNull();
      expect(idNumberProblem('passport', 'ab')).toMatch(/5 to 20/);
      expect(idNumberProblem('other', '')).toMatch(/Enter/);
    });
  });

  describe('special personal information', () => {
    it('keeps only non-empty, trimmed fields and nothing else', () => {
      expect(cleanSpecial({ allergies: '  Shellfish ', dietary: '', health: null, consent: { x: 1 } } as any)).toEqual({ allergies: 'Shellfish' });
      expect(cleanSpecial({ allergies: '   ' })).toBeNull();
      expect(cleanSpecial(null)).toBeNull();
    });
    it('needs a consent on file or recorded with the write', () => {
      const info = { allergies: 'Peanuts' };
      expect(specialWriteProblem(info, false, false)).toMatch(/consent/);
      expect(specialWriteProblem(info, true, false)).toBeNull();
      expect(specialWriteProblem(info, false, true)).toBeNull();
      // Clearing the notes never needs consent.
      expect(specialWriteProblem(null, false, false)).toBeNull();
    });
  });
});
