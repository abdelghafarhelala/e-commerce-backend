import {
  HttpStatus,
  Injectable,
  type ArgumentMetadata,
  type PipeTransform,
} from '@nestjs/common';
import { ApiException } from '../errors/api-exception';

/** Deeper than this is not a real request: refuse instead of walking it. */
const MAX_DEPTH = 32;

/**
 * The SECOND guard against NoSQL injection (Phase 8, Step 5). The first is
 * the DTO type checks (@IsString, @IsMongoId...), which refuse an object
 * where a value is expected. This one refuses any KEY starting with "$"
 * anywhere in a body or query string: MongoDB operators ({ "$ne": null },
 * { "$where": ... }) are never something a client should send us.
 *
 * Why not Mongoose's `sanitizeFilter`? It wraps EVERY operator in a filter,
 * ours included ({ expiresAt: { $gt: now } } would stop working), so all 74
 * operator uses in our code would need `mongoose.trusted()`. Checking at the
 * door protects the same queries, in one place.
 */
@Injectable()
export class RejectOperatorsPipe implements PipeTransform {
  transform(value: unknown, metadata: ArgumentMetadata): unknown {
    if (metadata.type === 'body' || metadata.type === 'query') {
      check(value, [], 0);
    }
    return value;
  }
}

function check(value: unknown, path: string[], depth: number): void {
  if (value === null || typeof value !== 'object') {
    return;
  }
  if (depth > MAX_DEPTH) {
    throw new ApiException(
      HttpStatus.BAD_REQUEST,
      'BODY_TOO_DEEP',
      'The request body is nested too deeply',
    );
  }
  for (const [key, child] of Object.entries(value)) {
    const childPath = [...path, key];
    if (key.startsWith('$')) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        'OPERATOR_NOT_ALLOWED',
        'Field names can not start with "$"',
        { path: childPath.join('.') },
      );
    }
    check(child, childPath, depth + 1);
  }
}
