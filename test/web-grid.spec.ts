import { addDays, dayLabel, days, lanes, longDate, mondayOf, shifted, span, todayIn, weekday } from '../web/lib/grid';

describe('week grid layout', () => {
  it('starts weeks on Monday and labels days en-ZA style', () => {
    expect(mondayOf('2026-11-18')).toBe('2026-11-16'); // a Wednesday
    expect(mondayOf('2026-11-22')).toBe('2026-11-16'); // a Sunday belongs to the week before
    expect(mondayOf('2026-11-16')).toBe('2026-11-16');
    expect(weekday('2026-11-22')).toBe(6);
    expect(dayLabel('2026-11-18')).toEqual({ weekday: 'Wed', day: 18 });
    expect(longDate('2026-12-24')).toBe('24 Dec 2026');
    expect(days('2026-12-30', 4)).toEqual(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
  });

  it('places a stay on its nights, not its departure morning', () => {
    // Window: Mon 16 to Sun 22 Nov.
    expect(span('2026-11-17', '2026-11-20', '2026-11-16', 7)).toEqual({ start: 1, length: 3, clippedStart: false, clippedEnd: false });
    // Leaves on the first morning of the window: no night inside it.
    expect(span('2026-11-10', '2026-11-16', '2026-11-16', 7)).toBeNull();
    // Arrives on the morning after the window.
    expect(span('2026-11-23', '2026-11-25', '2026-11-16', 7)).toBeNull();
  });

  it('clips stays that run off either edge of the window', () => {
    expect(span('2026-11-14', '2026-11-18', '2026-11-16', 7)).toEqual({ start: 0, length: 2, clippedStart: true, clippedEnd: false });
    expect(span('2026-11-21', '2026-11-26', '2026-11-16', 7)).toEqual({ start: 5, length: 2, clippedStart: false, clippedEnd: true });
    expect(span('2026-11-01', '2026-12-01', '2026-11-16', 7)).toEqual({ start: 0, length: 7, clippedStart: true, clippedEnd: true });
  });

  it('gives back-to-back stays one lane and puts enquiries under the booking they overlap', () => {
    const l = lanes([
      { id: 'enq', checkIn: '2026-11-17', checkOut: '2026-11-19', active: false },
      { id: 'a', checkIn: '2026-11-16', checkOut: '2026-11-18', active: true },
      { id: 'b', checkIn: '2026-11-18', checkOut: '2026-11-20', active: true },
      { id: 'enq2', checkIn: '2026-11-20', checkOut: '2026-11-21', active: false },
    ]);
    expect(l.get('a')).toBe(0);
    expect(l.get('b')).toBe(0);
    expect(l.get('enq')).toBe(1);
    expect(l.get('enq2')).toBe(0);
  });

  it('stacks overlapping enquiries into as many lanes as they need', () => {
    const l = lanes([
      { id: 'x', checkIn: '2026-11-16', checkOut: '2026-11-20', active: false },
      { id: 'y', checkIn: '2026-11-17', checkOut: '2026-11-19', active: false },
      { id: 'z', checkIn: '2026-11-18', checkOut: '2026-11-22', active: false },
    ]);
    expect(new Set(l.values()).size).toBe(3);
  });

  it('moves a dragged stay by whole nights, keeping its length', () => {
    expect(shifted('2026-11-17', '2026-11-20', '2026-11-19')).toEqual({ checkIn: '2026-11-19', checkOut: '2026-11-22' });
    expect(shifted('2026-12-30', '2027-01-02', '2027-01-05')).toEqual({ checkIn: '2027-01-05', checkOut: '2027-01-08' });
    expect(addDays('2026-11-01', -1)).toBe('2026-10-31');
  });

  it("knows today at the property, not in the browser's zone", () => {
    expect(todayIn('Africa/Johannesburg', new Date('2026-11-17T22:30:00Z'))).toBe('2026-11-18');
  });
});
