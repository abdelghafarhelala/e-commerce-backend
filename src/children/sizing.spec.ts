import { STARTER_LISTS } from '../attributes/starter-lists';
import { monthsBetween, usualHeight } from './growth';
import { sizeForAge, sizeForChild, sizeForHeight } from './sizing';

const sizes = STARTER_LISTS.size.values;
const keyOf = (cm: number) => sizeForHeight(sizes, cm).size?.key;

describe('the size chart', () => {
  it('has a place for every height, without a gap or an overlap', () => {
    for (const [i, size] of sizes.entries()) {
      if (i) expect(size.minHeightCm).toBe(sizes[i - 1].maxHeightCm! + 1);
      expect(size.maxHeightCm).toBeGreaterThan(size.minHeightCm!);
    }
  });

  it.each([
    [46, '0-3m'], // a small newborn
    [62, '0-3m'],
    [62.4, '0-3m'],
    [63, '3-6m'],
    [71, '6-9m'],
    [74.6, '9-12m'],
    [122, '6-7y'],
    [123, undefined],
  ])('%s cm: %s', (cm, key) => expect(keyOf(cm)).toBe(key));

  it('says what comes next, and nothing after the biggest', () => {
    expect(sizeForHeight(sizes, 71).nextSize?.key).toBe('9-12m');
    expect(sizeForHeight(sizes, 120).nextSize).toBeNull();
    expect(sizeForHeight(sizes, 140)).toEqual({ size: null, nextSize: null });
  });

  it('sizes without a height, or their order, don’t matter', () => {
    const [first, ...others] = sizes;
    const mixed = [...others].reverse();
    mixed.push({ ...first, minHeightCm: null, maxHeightCm: null });
    expect(sizeForHeight(mixed, 71).size?.key).toBe('6-9m');
    expect(sizeForHeight([], 71)).toEqual({ size: null, nextSize: null });
  });

  it('by age, for a child of the usual height, it is the size with that name', () => {
    const byAge = [2, 5, 8, 11, 17, 23, 34, 47, 59, 71, 83].map(
      (months) => sizeForAge(sizes, months).size?.key,
    );
    expect(byAge).toEqual(sizes.map(({ key }) => key));
  });
});

describe('a child', () => {
  const today = '2026-12-20';
  const child = (birthday: string, ...heights: [string, number][]) =>
    sizeForChild(
      sizes,
      { birthday, heights: heights.map(([on, cm]) => ({ on, cm })) },
      today,
    );

  it('counts months, and knows the usual heights between two lines', () => {
    expect(monthsBetween('2026-04-20', today)).toBeCloseTo(8, 1);
    expect(usualHeight(8)).toBe(69.7);
    expect(usualHeight(8.5)).toBeCloseTo(70.4);
    expect(usualHeight(-1)).toBe(49.5);
    expect(usualHeight(200)).toBe(126.9);
  });

  it('measured today', () => {
    expect(child('2026-04-20', [today, 70])).toMatchObject({
      size: { key: '6-9m' },
      nextSize: { key: '9-12m' },
      by: 'height',
      isNearNext: false,
      measureAgain: false,
    });
  });

  it('the next size is near', () => {
    expect(child('2026-04-20', [today, 73]).isNearNext).toBe(true);
    // Older children grow slowly: one centimeter lasts.
    expect(child('2022-12-20', [today, 102]).isNearNext).toBe(false);
    expect(child('2022-12-20', [today, 104]).isNearNext).toBe(true);
    // Nothing comes after the biggest one.
    expect(child('2019-12-20', [today, 122]).isNearNext).toBe(false);
  });

  it('grew since the last time', () => {
    const then = child('2026-04-20', ['2026-08-20', 63]);
    expect(then).toMatchObject({ size: { key: '6-9m' }, measureAgain: true });
  });

  it('a tall one stays tall', () => {
    // 5 cm more than usual at 5 months, so also at 8.
    expect(child('2026-04-20', ['2026-09-20', 70]).size?.key).toBe('9-12m');
  });

  it('never measured: by the birthday', () => {
    expect(child('2026-04-20')).toMatchObject({
      size: { key: '6-9m' },
      by: 'age',
      measureAgain: true,
    });
  });
});
