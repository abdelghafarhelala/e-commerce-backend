import { searchWords } from './search-text';

/**
 * Searching with a regex in texts that are saved as people wrote them (names
 * of customers, reviews). Products have a clean copy instead: searchText.
 */
export const escapeRegex = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Finds a word by its beginning, in any way to write it: احمد finds أحمد,
 * and فاطمه finds فاطمة. The word comes from searchWords(): only letters and
 * digits, nothing to escape.
 */
export const wordStart = (word: string) => ({
  $regex: `(^|[^\\p{L}\\p{N}])${anySpelling(word)}`,
  $options: 'i',
});

/** Emails are saved in small letters. */
export const emailStart = (text: string) => ({
  email: { $regex: `^${escapeRegex(text.toLowerCase())}` },
});

/**
 * The part of a phone that is always the same: 010..., 2010... and +2010...
 * are one phone. null: not a phone, or so short that almost every phone has it.
 */
export function phonePart(text: string): string | null {
  const digits = text.replace(/[\s+-]/g, '');
  if (!/^\d{4,}$/.test(digits)) return null;
  return digits.replace(/^((00)?20|0)(?=1)/, '');
}

/** The beginning of an email, or of the words of a name. */
export function nameOrEmail(text: string): Record<string, unknown>[] {
  const words = searchWords(text);
  return [
    emailStart(text),
    ...(words.length > 0
      ? [{ $and: words.map((word) => ({ name: wordStart(word) })) }]
      : []),
  ];
}

/** The same, or part of a phone. */
export function personSearch(text: string): Record<string, unknown>[] {
  const phone = phonePart(text);
  return [
    ...nameOrEmail(text),
    ...(phone ? [{ phone: { $regex: phone } }] : []),
  ];
}

function anySpelling(word: string): string {
  const same: Record<string, string> = {
    ا: '[اأإآٱ]',
    ي: '[يى]',
    ه: '[هة]',
  };
  return [...word]
    .map((letter) => `${same[letter] ?? letter}[\\x{064B}-\\x{065F}\\x{0640}]*`)
    .join('');
}
