import { pct, presets } from '../web/lib/reports';

describe('web report windows', () => {
  it('are [from, to) like a stay, and cross year ends', () => {
    const p = Object.fromEntries(presets('2026-01-15').map((w) => [w.key, [w.from, w.to]]));
    expect(p['this-month']).toEqual(['2026-01-01', '2026-02-01']);
    expect(p['last-month']).toEqual(['2025-12-01', '2026-01-01']);
    expect(p['next-month']).toEqual(['2026-02-01', '2026-03-01']);
    expect(p['next-30']).toEqual(['2026-01-15', '2026-02-14']);
    expect(p['last-30']).toEqual(['2025-12-16', '2026-01-15']);
    expect(Object.fromEntries(presets('2026-12-27').map((w) => [w.key, [w.from, w.to]]))['next-month']).toEqual(['2027-01-01', '2027-02-01']);
  });
  it('shows basis points as a percentage', () => {
    // en-ZA writes a decimal comma, as rand() does for cents.
    expect(pct(7250)).toBe('72,5%');
    expect(pct(10_000)).toBe('100%');
  });
});
