import { createHmac, timingSafeEqual } from 'node:crypto';

export function hmacHex(
  algorithm: 'sha256' | 'sha512',
  secret: string,
  data: string | Buffer,
): string {
  return createHmac(algorithm, secret).update(data).digest('hex');
}

/**
 * Constant-time comparison. `a === b` stops at the first different
 * character, so response times leak how much of a guess was right
 * (timing attack). timingSafeEqual always compares every byte.
 * It throws on different lengths, hence the length check first
 * (the length of a hex HMAC is public anyway).
 */
export function safeEqualHex(expected: string, received: unknown): boolean {
  if (typeof received !== 'string' || !/^[0-9a-f]+$/i.test(received)) {
    return false;
  }
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(received.toLowerCase(), 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}
