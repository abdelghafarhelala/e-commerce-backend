import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * An HTTP error with a stable, machine-readable `code` (e.g. TOTAL_CHANGED)
 * and optional `details`. Clients branch on the code, never on the message
 * (messages are for humans and may change or be translated).
 *
 * Response body: { statusCode, message, code, data: details }
 */
export class ApiException extends HttpException {
  constructor(
    status: HttpStatus,
    code: string,
    message: string,
    details?: unknown,
  ) {
    super({ message, code, details: details ?? null }, status);
  }
}
