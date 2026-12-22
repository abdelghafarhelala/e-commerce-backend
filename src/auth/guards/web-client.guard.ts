import {
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import type { Request } from 'express';
import { ApiException } from '../../common/errors/api-exception';

export const WEB_CLIENT_HEADER = 'X-Web-Client';

/**
 * Stops CSRF (another website using our visitor's cookie). A form on another
 * site can POST to us, but it can't add a custom header: for that the browser
 * asks us first (CORS), and only sites in CORS_ORIGINS get a yes.
 * SameSite=Strict already protects the cookie; this is the second lock.
 */
@Injectable()
export class WebClientGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    if (!request.header(WEB_CLIENT_HEADER)) {
      throw new ApiException(
        HttpStatus.FORBIDDEN,
        'WEB_CLIENT_HEADER_REQUIRED',
        `The ${WEB_CLIENT_HEADER} header is required`,
      );
    }
    return true;
  }
}
