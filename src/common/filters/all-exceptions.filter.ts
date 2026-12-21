import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { currentRequest } from '../request-context';
import { reportCrash } from '../errors/sentry';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const statusCode =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    if (statusCode >= 500) {
      this.logCrash(exception, host.switchToHttp().getRequest<Request>());
    }

    const extra = this.resolveCodeAndDetails(exception);
    const retryAfter = (extra.details as { retryAfter?: unknown } | null)
      ?.retryAfter;
    if (statusCode === 429 && typeof retryAfter === 'number') {
      // The standard header: seconds to wait before trying again.
      response.setHeader('Retry-After', String(retryAfter));
    }
    response.status(statusCode).json({
      statusCode,
      message: this.resolveMessage(exception),
      ...(extra.code ? { code: extra.code } : {}),
      data: extra.details,
    });
  }

  /**
   * A 500 is a bug or an outage: the client gets a short message (details
   * help attackers), and the server log gets everything. The query string is
   * left out: it can hold secrets (?token=... in reset and verify links).
   */
  private logCrash(exception: unknown, request: Request): void {
    const path = (request.originalUrl ?? request.url ?? '').split('?')[0];
    const reason =
      exception instanceof Error ? exception.message : String(exception);
    this.logger.error(
      `${request.method} ${path}: ${reason}`,
      exception instanceof Error ? exception.stack : undefined,
    );
    // Phase 11, Step 2: someone must be TOLD (does nothing without Sentry).
    reportCrash(exception, {
      requestId: currentRequest()?.requestId,
      route: `${request.method} ${path}`,
      // What JwtStrategy put there (Phase 8), if the caller was logged in.
      userId: (request as Request & { user?: { userId?: string } }).user
        ?.userId,
    });
  }

  /** ApiException adds a machine-readable code and optional details. */
  private resolveCodeAndDetails(exception: unknown): {
    code?: string;
    details: unknown;
  } {
    if (!(exception instanceof HttpException)) {
      return { details: null };
    }
    const body = exception.getResponse();
    if (typeof body !== 'object' || body === null) {
      return { details: null };
    }
    const { code, details } = body as { code?: unknown; details?: unknown };
    return {
      code: typeof code === 'string' ? code : undefined,
      details: details ?? null,
    };
  }

  private resolveMessage(exception: unknown): string {
    if (!(exception instanceof HttpException)) {
      return 'Internal server error';
    }

    const body = exception.getResponse();
    if (typeof body === 'string') {
      return body;
    }
    if (typeof body === 'object' && body !== null && 'message' in body) {
      const raw = body.message;
      if (Array.isArray(raw)) {
        return raw.map(String).join(', ');
      }
      if (typeof raw === 'string') {
        return raw;
      }
    }
    return exception.message;
  }
}
