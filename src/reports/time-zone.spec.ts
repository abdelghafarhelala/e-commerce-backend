import { previousDay, zonedDayRange } from './time-zone';

/** Phase 5, Step 9: "yesterday" is a business-time-zone question. */
describe('time zones for daily reports', () => {
  const CAIRO = 'Africa/Cairo';

  it('a Cairo day in winter (UTC+2) starts at 22:00 UTC the day before', () => {
    expect(zonedDayRange('2026-12-14', CAIRO)).toEqual({
      from: new Date('2026-12-13T22:00:00Z'),
      to: new Date('2026-12-14T22:00:00Z'),
    });
  });

  it('in summer time (UTC+3) it starts at 21:00 UTC', () => {
    expect(zonedDayRange('2026-07-01', CAIRO).from).toEqual(
      new Date('2026-06-30T21:00:00Z'),
    );
  });

  it('the day summer time starts has 23 hours', () => {
    // Egypt: last Friday of April, 00:00 -> 01:00.
    const { from, to } = zonedDayRange('2026-04-24', CAIRO);
    expect(from).toEqual(new Date('2026-04-23T22:00:00Z'));
    expect(to).toEqual(new Date('2026-04-24T21:00:00Z'));
    expect((to.getTime() - from.getTime()) / 3_600_000).toBe(23);
  });

  it('at 00:30 in Cairo, "yesterday" is the Cairo yesterday, not the UTC one', () => {
    // 2026-12-14 22:30 UTC = 2026-12-15 00:30 Cairo.
    const now = new Date('2026-12-14T22:30:00Z');
    expect(previousDay(now, CAIRO)).toBe('2026-12-14');
    expect(previousDay(now, 'UTC')).toBe('2026-12-13'); // the naive answer
  });

  it('rejects a date that is not YYYY-MM-DD', () => {
    expect(() => zonedDayRange('14/12/2026', CAIRO)).toThrow();
    expect(() => zonedDayRange('2026-02-30', CAIRO)).toThrow();
  });
});
