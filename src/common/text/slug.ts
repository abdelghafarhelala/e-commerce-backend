/**
 * A URL-friendly name ("slug"): lower case, letters and digits joined by
 * "-". Arabic letters are kept (browsers show them; they travel encoded),
 * as product slugs have done since Phase 1.
 *
 * Phase 10, Step 1: attributes and categories used an English-only rule
 * (`[^a-z0-9]`), so an Arabic name became "" and saving failed with a 500.
 * Returns "" when nothing usable is left: the caller decides what to do.
 */
export function slugify(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
}
