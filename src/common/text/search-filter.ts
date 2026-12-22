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
