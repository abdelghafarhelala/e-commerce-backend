/**
 * One clean ("normalized") form of a text, for search (Phase 6, Step 6).
 *
 * The same word can be typed in many ways, especially in Arabic:
 * أكواب / اكواب / إكواب, with or without vowel marks. We clean the text into
 * ONE form when we SAVE a product (Product.searchText) and when we SEARCH,
 * so both sides always compare the same thing.
 *
 * Rules:
 * - lowercase (English);
 * - remove Arabic vowel marks (tashkeel) and the tatweel stretch (ـ);
 * - every alef form (أ إ آ ٱ) -> ا, ى -> ي, ة -> ه;
 * - anything that is not a letter or a digit -> a space; squeeze spaces.
 */

// U+064B..U+065F: harakat (fatha, damma, kasra, sukun, shadda, tanween...),
// U+0670: superscript alef, U+0640: tatweel.
const ARABIC_MARKS = /[ً-ٰٟـ]/g;
const ALEF_FORMS = /[آأإٱ]/g; // آ أ إ ٱ
const NOT_LETTER_OR_DIGIT = /[^\p{L}\p{N}]+/gu;

export function normalizeSearchText(text: string): string {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(ARABIC_MARKS, '')
    .replace(ALEF_FORMS, 'ا') // ا
    .replace(/ى/g, 'ي') // ى -> ي
    .replace(/ة/g, 'ه') // ة -> ه
    .replace(NOT_LETTER_OR_DIGIT, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/**
 * What a product saves for search, from its two names: `searchText` holds the
 * words of both, `searchTextAr` only the Arabic ones (for suggestions).
 */
export function productSearchTexts(
  name: string,
  nameAr: string | null | undefined,
): { searchText: string; searchTextAr: string | null } {
  return {
    searchText: normalizeSearchText(`${name} ${nameAr ?? ''}`),
    searchTextAr: normalizeSearchText(nameAr ?? '') || null,
  };
}

/** The unique words of the clean text, in order. */
export function searchWords(text: string): string[] {
  const clean = normalizeSearchText(text);
  return clean ? [...new Set(clean.split(' '))] : [];
}

/**
 * The brand in the same clean form, or null when there is no brand
 * (Phase 6 follow-up). Used both to save Product.brandKey and to filter,
 * so both sides always match: "  ACME " and "acme" -> "acme".
 */
export function brandKeyOf(brand: string | null | undefined): string | null {
  return normalizeSearchText(brand ?? '') || null;
}
