import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { Response } from 'express';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const statusCode =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    const extra = this.resolveCodeAndDetails(exception);
    response.status(statusCode).json({
      statusCode,
      message: this.resolveMessage(exception),
      ...(extra.code ? { code: extra.code } : {}),
      data: extra.details,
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
