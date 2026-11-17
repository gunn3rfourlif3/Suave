import * as api from '../src/modules/properties/room-type.rules';
import * as web from '../web/lib/beds';

/**
 * web/lib/beds.ts is a hand copy of the API's bed rules (web/ cannot import
 * from src/). If they drift, the form would tell an owner a room sleeps four
 * while the API refuses it for sleeping three.
 */
describe('web bed vocabulary matches the API', () => {
  it('has the same bed types, in the same order', () => {
    expect([...web.BED_TYPES]).toEqual([...api.BED_TYPES]);
  });

  it('agrees on how many each bed sleeps and what it is called', () => {
    expect(web.BED_SLEEPS).toEqual(api.BED_SLEEPS);
    expect(web.BED_LABELS).toEqual(api.BED_LABELS);
  });

  it.each([
    [[{ type: 'king', count: 1 }, { type: 'twin', count: 2 }]],
    [[{ type: 'queen', count: 1 }, { type: 'cot', count: 1 }]],
    [[{ type: 'bunk', count: 2 }, { type: 'sofa_bed', count: 1 }]],
  ] as const)('counts and describes %j the same way', (beds) => {
    const list = beds.map((b) => ({ ...b })) as any[];
    expect(web.bedsSleep(list)).toBe(api.bedsSleep(list));
    expect(web.describeBeds(list)).toBe(api.describeBeds(list));
  });
});
