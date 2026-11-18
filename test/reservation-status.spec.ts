import {
  ACTIVE_STATUSES, changeProblem, makeReference, STATUSES, TRANSITIONS, transitionProblem,
} from '../src/modules/reservations/reservation-status';

const ctx = { checkIn: '2026-12-20', checkOut: '2026-12-23', today: '2026-12-20' };

describe('reservation status machine', () => {
  it('holds the room in exactly the statuses the exclusion constraint covers', () => {
    // Must match WHERE ("status" IN ('hold','confirmed','checked_in')) in 1763500000000-Reservations.ts.
    expect([...ACTIVE_STATUSES]).toEqual(['hold', 'confirmed', 'checked_in']);
  });

  it('allows the documented transitions and nothing else', () => {
    const allowed: string[] = [];
    for (const from of STATUSES) for (const to of TRANSITIONS[from]) allowed.push(`${from}>${to}`);
    expect(allowed.sort()).toEqual([
      'checked_in>checked_out',
      'confirmed>cancelled', 'confirmed>checked_in', 'confirmed>no_show',
      'enquiry>cancelled', 'enquiry>confirmed', 'enquiry>hold',
      'hold>cancelled', 'hold>confirmed',
    ]);
  });

  it('treats departed, cancelled and no-show as final', () => {
    for (const from of ['checked_out', 'cancelled', 'no_show'] as const) {
      for (const to of STATUSES) expect(transitionProblem(from, to, ctx)).not.toBeNull();
    }
  });

  it('explains refused transitions in sentences', () => {
    expect(transitionProblem('hold', 'checked_in', ctx)).toBe('A reservation that is provisional cannot become in house.');
    expect(transitionProblem('confirmed', 'confirmed', ctx)).toBe('This reservation is already confirmed.');
    expect(transitionProblem('enquiry', 'hold', ctx)).toBeNull();
  });

  it('checks in only from the arrival day until the departure day', () => {
    expect(transitionProblem('confirmed', 'checked_in', { ...ctx, today: '2026-12-19' })).toBe('Too early to check in: arrival is 20 Dec 2026.');
    expect(transitionProblem('confirmed', 'checked_in', ctx)).toBeNull();
    expect(transitionProblem('confirmed', 'checked_in', { ...ctx, today: '2026-12-22' })).toBeNull(); // a late arrival
    expect(transitionProblem('confirmed', 'checked_in', { ...ctx, today: '2026-12-23' })).toMatch(/ended on 23 Dec 2026/);
  });

  it('marks a no-show only once arrival day has come', () => {
    expect(transitionProblem('confirmed', 'no_show', { ...ctx, today: '2026-12-19' })).toMatch(/before 20 Dec 2026/);
    expect(transitionProblem('confirmed', 'no_show', ctx)).toBeNull();
  });

  it('lets a stay change until it is over, but never the arrival of a guest in house', () => {
    expect(changeProblem('confirmed', { checkIn: true })).toBeNull();
    expect(changeProblem('checked_in', { checkIn: false })).toBeNull();
    expect(changeProblem('checked_in', { checkIn: true })).toMatch(/arrival date cannot change/);
    expect(changeProblem('cancelled', {})).toMatch(/can no longer be changed/);
  });

  it('makes references from the property initials with no look-alike characters', () => {
    let i = 0;
    const seq = [0, 0.2, 0.4, 0.6, 0.99];
    expect(makeReference('Kloof House', () => seq[i++ % seq.length])).toMatch(/^KH-[A-Z0-9]{5}$/);
    expect(makeReference('Villa')).toMatch(/^VI-/);
    expect(makeReference('  ')).toMatch(/^SV-/);
    for (let k = 0; k < 500; k++) expect(makeReference('Kloof House').slice(3)).not.toMatch(/[01258BGILOSZ6]/);
  });
});
