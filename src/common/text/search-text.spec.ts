import { brandKeyOf, normalizeSearchText, searchWords } from './search-text';

/**
 * Phase 6, Step 6: one clean form of the text, used when SAVING a product
 * and when SEARCHING, so both sides always compare the same thing.
 */
describe('normalizeSearchText', () => {
  it('lowercases English', () => {
    expect(normalizeSearchText('Blue MUG')).toBe('blue mug');
  });

  it('writes every form of alef as ا', () => {
    expect(normalizeSearchText('أكواب')).toBe('اكواب');
    expect(normalizeSearchText('إكواب')).toBe('اكواب');
    expect(normalizeSearchText('آكواب')).toBe('اكواب');
    expect(normalizeSearchText('ٱكواب')).toBe('اكواب');
  });

  it('removes the vowel marks (tashkeel) and the tatweel stretch', () => {
    expect(normalizeSearchText('مَكْتَبَة')).toBe('مكتبه');
    expect(normalizeSearchText('كـــوب')).toBe('كوب');
  });

  it('writes ى as ي and ة as ه', () => {
    expect(normalizeSearchText('مستشفى')).toBe('مستشفي');
    expect(normalizeSearchText('مكتبة')).toBe('مكتبه');
  });

  it('turns punctuation into spaces and squeezes spaces', () => {
    expect(normalizeSearchText('  Blue-Mug,  (XL)!  ')).toBe('blue mug xl');
  });

  it('keeps digits, Arabic and English together', () => {
    expect(normalizeSearchText('كوب Mug 350ml')).toBe('كوب mug 350ml');
  });

  it('returns an empty string for nothing useful', () => {
    expect(normalizeSearchText(' ,.!? ')).toBe('');
  });
});

describe('searchWords', () => {
  it('splits the clean text into unique words', () => {
    expect(searchWords('Blue mug, BLUE')).toEqual(['blue', 'mug']);
  });
});

describe('brandKeyOf', () => {
  it('cleans the brand like the search text', () => {
    expect(brandKeyOf('  ACME ')).toBe('acme');
    expect(brandKeyOf('أَبو علي')).toBe('ابو علي');
  });

  it('no brand (or only spaces) -> null', () => {
    expect(brandKeyOf(undefined)).toBeNull();
    expect(brandKeyOf(null)).toBeNull();
    expect(brandKeyOf('   ')).toBeNull();
  });
});
