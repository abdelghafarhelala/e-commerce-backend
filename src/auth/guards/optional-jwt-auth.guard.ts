import { ExecutionContext, Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { Request } from 'express';

/**
 * For routes that work for guests AND logged-in users (the cart).
 *
 * - No Authorization header  -> guest (request.user is undefined).
 * - Header present           -> normal JWT check: an invalid or expired token
 *   is a 401, NOT a silent fallback to "guest". Otherwise a logged-in user
 *   whose token expired would suddenly see an empty guest cart, instead of
 *   the app refreshing the token.
 */
@Injectable()
export class OptionalJwtAuthGuard extends AuthGuard('jwt') {
  canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<Request>();
    if (!request.headers.authorization) {
      return true;
    }
    return super.canActivate(context);
  }
}
