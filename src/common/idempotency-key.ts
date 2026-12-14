import { BadRequestException } from '@nestjs/common';

const IDEMPOTENCY_KEY = /^[\w.:-]{1,128}$/;

/** The Idempotency-Key header, validated. One key per attempt, reused on retries. */
export function requireIdempotencyKey(value: string | undefined): string {
  if (!value || !IDEMPOTENCY_KEY.test(value)) {
    throw new BadRequestException(
      'Idempotency-Key header is required (letters, digits, - _ . : up to 128)',
    );
  }
  return value;
}
