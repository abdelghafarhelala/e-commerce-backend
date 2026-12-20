import { HttpStatus } from '@nestjs/common';
import { ApiException } from './api-exception';

/**
 * 429, the same for every limit in the app. The error filter also copies
 * `retryAfter` into the standard `Retry-After` header (seconds to wait), so
 * the app can say "try again in 4 minutes".
 */
export class TooManyRequestsException extends ApiException {
  constructor(retryAfterSeconds: number) {
    const retryAfter = Math.max(1, Math.ceil(retryAfterSeconds));
    super(
      HttpStatus.TOO_MANY_REQUESTS,
      'TOO_MANY_REQUESTS',
      `Too many requests, try again in ${retryAfter} seconds`,
      { retryAfter },
    );
  }
}
