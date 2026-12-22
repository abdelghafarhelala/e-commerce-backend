/**
 * Dates are STORED in UTC (always). A "day" in a report is a BUSINESS day:
 * midnight to midnight in the shop's time zone. Cairo is UTC+2, or UTC+3 in
 * summer time, so a Cairo day is NOT 00:00-24:00 UTC, and some days have 23
 * or 25 hours. Built on Intl only (no library).
 */

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The wall-clock parts of `instant` in `timeZone`. */
function wallClock(instant: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant);
  const get = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value);
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
    second: get('second'),
  };
}

/** How far `timeZone` is ahead of UTC at `instant`, in ms. */
function offsetMs(instant: Date, timeZone: string): number {
  const w = wallClock(instant, timeZone);
  const asUtc = Date.UTC(
    w.year,
    w.month - 1,
    w.day,
    w.hour,
    w.minute,
    w.second,
  );
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/** The UTC instant when the wall clock in `timeZone` shows y-m-d 00:00. */
function startOfDay(y: number, m: number, d: number, timeZone: string): Date {
  const guess = Date.UTC(y, m - 1, d);
  // Two passes: the offset at the guess may differ from the offset at the
  // real answer when summer time changes that night.
  let result = guess - offsetMs(new Date(guess), timeZone);
  result = guess - offsetMs(new Date(result), timeZone);
  return new Date(result);
}

/** [from, to) in UTC for the business day `day` (YYYY-MM-DD). */
export function zonedDayRange(
  day: string,
  timeZone: string,
): { from: Date; to: Date } {
  const match = DAY.exec(day);
  const [y, m, d] = match ? match.slice(1).map(Number) : [];
  const check = match ? new Date(Date.UTC(y, m - 1, d)) : null;
  if (!check || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) {
    throw new Error(`"${day}" is not a valid YYYY-MM-DD date`);
  }
  const next = new Date(Date.UTC(y, m - 1, d + 1));
  return {
    from: startOfDay(y, m, d, timeZone),
    to: startOfDay(
      next.getUTCFullYear(),
      next.getUTCMonth() + 1,
      next.getUTCDate(),
      timeZone,
    ),
  };
}

/** The business day before the one `now` falls in, as YYYY-MM-DD. */
export function previousDay(now: Date, timeZone: string): string {
  const today = wallClock(now, timeZone);
  const yesterday = new Date(
    Date.UTC(today.year, today.month - 1, today.day - 1),
  );
  return yesterday.toISOString().slice(0, 10);
}

/** The business day `now` falls in, as YYYY-MM-DD. */
export function dayIn(now: Date, timeZone: string): string {
  const { year, month, day } = wallClock(now, timeZone);
  return new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);
}

/** The last `count` business days, today last. */
export function lastDays(now: Date, timeZone: string, count: number): string[] {
  const { year, month, day } = wallClock(now, timeZone);
  return Array.from({ length: count }, (_, i) =>
    new Date(Date.UTC(year, month - 1, day - (count - 1) + i))
      .toISOString()
      .slice(0, 10),
  );
}
