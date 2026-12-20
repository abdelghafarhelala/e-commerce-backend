import { createHash } from 'node:crypto';

/**
 * JWT keys (Phase 8, Step 8.1).
 *
 * The ONLY algorithm we sign and accept. A token's header names its own
 * algorithm; trusting it is a classic hole ("alg": "none" = no signature).
 */
export const JWT_ALGORITHM = 'HS256' as const;

/**
 * A short name for a secret, written in every token's header (`kid`), so we
 * know which secret to check it with. A hash: it never gives the secret away.
 */
export function keyId(secret: string): string {
  return createHash('sha256').update(secret).digest('base64url').slice(0, 8);
}

/**
 * The secret to check a token with: the current one, or the previous one
 * during a rotation. A token without `kid` was made before key ids existed:
 * the current secret. An unknown `kid`: null (the token is refused).
 */
export function secretForKeyId(
  kid: string | undefined,
  current: string,
  previous: string | undefined,
): string | null {
  if (kid === undefined || kid === keyId(current)) {
    return current;
  }
  if (previous && kid === keyId(previous)) {
    return previous;
  }
  return null;
}
