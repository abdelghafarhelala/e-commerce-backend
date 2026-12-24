import { DELETED_USER_NAME } from '../users/schemas/user.schema';

/** How the size she bought was, for her child. */
export enum ReviewFit {
  Small = 'small',
  AsExpected = 'as_expected',
  Big = 'big',
}

/**
 * The name everybody sees: "Mona A.". A review can say how tall a child is,
 * so it doesn't also say whose child. null: the account was deleted.
 */
export function shortName(name: string): string | null {
  if (name === DELETED_USER_NAME) return null;
  const [first = '', ...others] = name.trim().split(/\s+/);
  const letter = others[0] && Array.from(others[0])[0];
  return letter ? `${first} ${letter.toUpperCase()}.` : first;
}
