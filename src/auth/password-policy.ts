import { HttpStatus } from '@nestjs/common';
import { ApiException } from '../common/errors/api-exception';
import { COMMON_PASSWORDS } from './common-passwords';

export const PASSWORD_MIN_CHARS = 8;
/** bcrypt reads only the first 72 BYTES: the rest would be silently ignored. */
export const PASSWORD_MAX_BYTES = 72;

export type PasswordProblem =
  'TOO_SHORT' | 'TOO_LONG' | 'SAME_AS_PERSONAL_INFO' | 'COMMON_PASSWORD';

/** What we know about the password's owner, to refuse "my name" passwords. */
export interface PasswordOwner {
  email?: string;
  name?: string;
}

const MESSAGES: Record<PasswordProblem, string> = {
  TOO_SHORT: `The password needs at least ${PASSWORD_MIN_CHARS} characters`,
  TOO_LONG: `The password is too long (at most ${PASSWORD_MAX_BYTES} bytes)`,
  SAME_AS_PERSONAL_INFO: 'The password must not be your email or your name',
  COMMON_PASSWORD: 'This password is too common and easy to guess',
};

/**
 * Current NIST advice: length, and "not on a list of guessable passwords".
 * No "must contain a symbol" rules: they make passwords harder to remember,
 * not harder to guess (people write "Password1!").
 * Returns null when the password is fine.
 */
export function passwordProblem(
  password: string,
  owner: PasswordOwner,
): PasswordProblem | null {
  // [...password] counts letters, not UTF-16 units (emoji, rare scripts).
  if ([...password].length < PASSWORD_MIN_CHARS) {
    return 'TOO_SHORT';
  }
  if (Buffer.byteLength(password, 'utf8') > PASSWORD_MAX_BYTES) {
    return 'TOO_LONG';
  }
  const normalized = squash(password);
  if (personalValues(owner).includes(normalized)) {
    return 'SAME_AS_PERSONAL_INFO';
  }
  const lower = password.trim().toLowerCase();
  if (COMMON_PASSWORDS.has(lower) || isRepeatOrRun(lower)) {
    return 'COMMON_PASSWORD';
  }
  return null;
}

/** Throws 400 WEAK_PASSWORD, `data: { reason }`, when the password is refused. */
export function assertStrongPassword(
  password: string,
  owner: PasswordOwner,
): void {
  const reason = passwordProblem(password, owner);
  if (reason) {
    throw new ApiException(
      HttpStatus.BAD_REQUEST,
      'WEAK_PASSWORD',
      MESSAGES[reason],
      { reason },
    );
  }
}

/** Lower case, spaces removed: "Ahmed Ali" and "ahmedali" are the same. */
function squash(value: string): string {
  return value.toLowerCase().replace(/\s+/g, '');
}

function personalValues(owner: PasswordOwner): string[] {
  const values: string[] = [];
  if (owner.email) {
    values.push(squash(owner.email), squash(owner.email.split('@')[0]));
  }
  if (owner.name) {
    values.push(squash(owner.name));
  }
  return values.filter((v) => v.length > 0);
}

/** "aaaaaaaa", "12345678", "abcdefgh", "98765432": one key held, or a run. */
function isRepeatOrRun(value: string): boolean {
  const codes = [...value].map((c) => c.codePointAt(0)!);
  const steps = new Set(codes.slice(1).map((code, i) => code - codes[i]));
  return steps.size === 1 && [0, 1, -1].includes([...steps][0]);
}
