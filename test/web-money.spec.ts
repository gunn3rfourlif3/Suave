import { parseRand, randInput } from '../web/lib/rates';

// The price grid saves what the owner types; a misread comma would sell a
// R3 200,50 room for R320 050.
describe('web rand input', () => {
  it.each([
    ['3200', 320000],
    ['3 200', 320000],
    ['R3200', 320000],
    ['r 3 200', 320000],
    ['3200,50', 320050],
    ['3200.5', 320050],
    ['0', null],
    ['', null],
    ['-5', null],
    ['3,200.00', null],
    ['12.345', null],
    ['abc', null],
  ])('%j -> %j', (typed, cents) => {
    expect(parseRand(typed)).toBe(cents);
  });

  it('round-trips what it shows', () => {
    for (const c of [320000, 320050, 99, 1]) expect(parseRand(randInput(c))).toBe(c);
    expect(randInput(null)).toBe('');
  });
});
