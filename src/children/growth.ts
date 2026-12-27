/**
 * How tall children usually are, in cm: the middle of the World Health
 * Organization's tables (length/height-for-age 0 to 5 years, height-for-age 5
 * to 19 years), the average of boys and girls. We never ask which it is.
 *
 * Only to guess a size, never to say whether a child grows well.
 * https://www.who.int/tools/child-growth-standards/standards/length-height-for-age
 */
const USUAL: [months: number, cm: number][] = [
  [0, 49.5],
  [1, 54.2],
  [2, 57.7],
  [3, 60.6],
  [4, 63.0],
  [5, 65.0],
  [6, 66.7],
  [7, 68.2],
  [8, 69.7],
  [9, 71.1],
  [10, 72.4],
  [11, 73.7],
  [12, 74.9],
  [15, 78.3],
  [18, 81.5],
  [21, 84.4],
  [24, 87.1],
  [30, 91.3],
  [36, 95.6],
  [42, 99.4],
  [48, 103.0],
  [54, 106.4],
  [60, 109.7],
  [66, 112.5],
  [72, 115.5],
  [78, 118.4],
  [84, 121.3],
  [90, 124.1],
  [96, 126.9],
];

/** Between two lines of the table: on a straight line. Older: the last one. */
export function usualHeight(months: number): number {
  const after = USUAL.findIndex(([at]) => at >= months);
  if (after === -1) return USUAL[USUAL.length - 1][1];
  if (after === 0) return USUAL[0][1];
  const [from, low] = USUAL[after - 1];
  const [to, high] = USUAL[after];
  return low + ((high - low) * (months - from)) / (to - from);
}

/** "2026-04-20" to "2026-12-20": 8. Parts of a month count. */
export function monthsBetween(from: string, to: string): number {
  const DAYS_A_MONTH = 30.4375;
  return (Date.parse(to) - Date.parse(from)) / (86_400_000 * DAYS_A_MONTH);
}
