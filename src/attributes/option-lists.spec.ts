import { findByText, sameTextKey, type OptionValue } from './option-lists';
import { STARTER_LISTS } from './starter-lists';

const value = (key: string, name: string, nameAr: string) =>
  ({ key, name, nameAr, order: 1 }) as OptionValue;

const SIZES = [
  value('6-9m', '6-9 months', '6-9 شهور'),
  value('1-2y', '1-2 years', '1-2 سنة'),
];

describe('finding a listed value from typed text', () => {
  it.each([
    ['6-9 months', '6-9m'],
    [' 6-9 MONTHS ', '6-9m'],
    ['6 – 9 months', '6-9m'], // a long dash, and spaces around it
    ['6-9M', '6-9m'], // the key
    ['6-9 شهور', '6-9m'], // the Arabic name
  ])('%p is %p', (text, key) => {
    expect(findByText(SIZES, text)?.key).toBe(key);
  });

  it.each(['12y', '1.2y', '6-9', '6-12 months', 'XL', '', '  '])(
    '%p is nothing in the list: never a guess',
    (text) => {
      expect(findByText(SIZES, text)).toBeUndefined();
    },
  );

  it('Arabic spelling does not matter', () => {
    const colors = [value('blue', 'Blue', 'أزرق')];
    expect(findByText(colors, 'ازرق')?.key).toBe('blue');
  });
});

describe('the starter lists', () => {
  it.each(['size', 'color'] as const)(
    '%s: no two values can be confused',
    (kind) => {
      const texts = STARTER_LISTS[kind].values.flatMap((v) => [
        ...new Set([v.key, v.name, v.nameAr].map(sameTextKey)),
      ]);
      expect(new Set(texts).size).toBe(texts.length);
    },
  );

  it('every color has a real hex; no size has invented centimeters', () => {
    for (const { hex } of STARTER_LISTS.color.values) {
      expect(hex).toMatch(/^#[0-9A-F]{6}$/);
    }
    for (const size of STARTER_LISTS.size.values) {
      expect(size.ageGroup).toBeTruthy();
      expect(size).not.toHaveProperty('minHeightCm');
    }
  });
});
