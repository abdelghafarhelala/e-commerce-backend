import { slugify } from './slug';

describe('slugify', () => {
  it.each([
    ['Shoe Size', 'shoe-size'],
    ['  Big Size! ', 'big-size'],
    ['T-Shirts & Tops', 't-shirts-tops'],
    ['اللون', 'اللون'], // Arabic letters stay (as product slugs since Phase 1)
    ['ملابس رجالي', 'ملابس-رجالي'],
    ['Size 42', 'size-42'],
    ['!!!', ''], // nothing usable: the caller decides (400, or a fallback)
    ['', ''],
  ])('%p -> %p', (input, expected) => {
    expect(slugify(input)).toBe(expected);
  });
});
