import { ExecutionContext, Injectable } from '@nestjs/common';
import { ThrottlerGuard, type ThrottlerLimitDetail } from '@nestjs/throttler';
import { TooManyRequestsException } from '../errors/too-many-requests.exception';

/**
 * @nestjs/throttler's guard, on every route (APP_GUARD). It counts per IP
 * (req.ip, which TRUST_PROXY makes correct behind a load balancer) and per
 * route. We only change the error: our usual 429 body with a `code`.
 */
@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
  protected throwThrottlingException(
    _context: ExecutionContext,
    detail: ThrottlerLimitDetail,
  ): Promise<void> {
    throw new TooManyRequestsException(detail.timeToBlockExpire);
  }
}
