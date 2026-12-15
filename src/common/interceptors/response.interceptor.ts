import {
  CallHandler,
  ExecutionContext,
  HttpStatus,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { HTTP_CODE_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { Request, Response } from 'express';
import { Observable, map } from 'rxjs';
import { RESPONSE_MESSAGE_KEY } from '../decorators/response-message.decorator';

interface PaginatedPayload {
  data: unknown[];
  page: number;
  totalPages: number;
}

function isPaginated(value: unknown): value is PaginatedPayload {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const payload = value as Record<string, unknown>;
  return (
    Array.isArray(payload.data) &&
    typeof payload.page === 'number' &&
    typeof payload.totalPages === 'number'
  );
}

interface CursorPayload {
  data: unknown[];
  nextCursor: string | null;
  hasMore: boolean;
}

/** Cursor pages (Phase 6, Step 4): { data, nextCursor, hasMore }. */
function isCursorPage(value: unknown): value is CursorPayload {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const payload = value as Record<string, unknown>;
  return (
    Array.isArray(payload.data) &&
    'nextCursor' in payload &&
    typeof payload.hasMore === 'boolean'
  );
}

@Injectable()
export class ResponseInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const response = context.switchToHttp().getResponse<Response>();
    const request = context.switchToHttp().getRequest<Request>();
    const message =
      this.reflector.getAllAndOverride<string>(RESPONSE_MESSAGE_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? 'success';
    const explicitStatus = this.reflector.getAllAndOverride<number>(
      HTTP_CODE_METADATA,
      [context.getHandler(), context.getClass()],
    );
    const defaultStatus =
      explicitStatus ??
      (request.method === 'POST' ? HttpStatus.CREATED : HttpStatus.OK);

    return next.handle().pipe(
      map((payload: unknown) => {
        // A handler can choose the status at runtime (e.g. checkout answers
        // 201 for a new order but 200 for an idempotent replay).
        const runtimeStatus = (response.locals as { statusCode?: number })
          ?.statusCode;
        const statusCode = runtimeStatus ?? defaultStatus;
        response.status(statusCode);
        if (isPaginated(payload)) {
          return {
            statusCode,
            message,
            data: payload.data,
            page: payload.page,
            hasData: payload.data.length > 0,
            totalPages: payload.totalPages,
          };
        }
        if (isCursorPage(payload)) {
          return {
            statusCode,
            message,
            data: payload.data,
            nextCursor: payload.nextCursor,
            hasMore: payload.hasMore,
          };
        }
        return {
          statusCode,
          message,
          data: payload ?? null,
        };
      }),
    );
  }
}
