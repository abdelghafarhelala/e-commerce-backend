import { HttpStatus } from '@nestjs/common';
import { isValidObjectId, Types } from 'mongoose';
import { ApiException } from '../errors/api-exception';

/**
 * Cursor ("bookmark") pagination for lists sorted newest first
 * (createdAt desc, then _id desc as the tie-breaker). Phase 6, Step 4.
 *
 * Instead of "skip the first 40", the client says "continue after this
 * product". With the index { ..., createdAt: -1, _id: -1 }, MongoDB jumps
 * straight to the bookmark: page 5,000 costs the same as page 2.
 *
 * The cursor is the last product's createdAt + _id, as base64url JSON.
 * Clients must treat it as a black box: we can change what's inside
 * (that's what `v` is for) without breaking them.
 */
export interface Cursor {
  createdAt: Date;
  id: Types.ObjectId;
}

const VERSION = 1;

export function encodeCursor(cursor: Cursor): string {
  const json = JSON.stringify({
    v: VERSION,
    c: cursor.createdAt.toISOString(),
    i: cursor.id.toHexString(),
  });
  return Buffer.from(json).toString('base64url');
}

export function invalidCursor(): ApiException {
  return new ApiException(
    HttpStatus.BAD_REQUEST,
    'INVALID_CURSOR',
    'The cursor is invalid or expired. Start again from the first page.',
  );
}

/** Throws 400 INVALID_CURSOR for anything we did not produce ourselves. */
export function decodeCursor(raw: string): Cursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw invalidCursor();
  }
  if (typeof parsed !== 'object' || parsed === null) throw invalidCursor();
  const { v, c, i } = parsed as Record<string, unknown>;
  if (v !== VERSION || typeof c !== 'string' || typeof i !== 'string') {
    throw invalidCursor();
  }
  const createdAt = new Date(c);
  if (Number.isNaN(createdAt.getTime()) || !isValidObjectId(i)) {
    throw invalidCursor();
  }
  return { createdAt, id: new Types.ObjectId(i) };
}

/**
 * "Strictly after the bookmark" in newest-first order:
 *   createdAt < c, or (createdAt = c and _id < id).
 * Written as a range ($lte) plus a tie-breaker: the range lets MongoDB use
 * the index bounds to jump; the $or only drops the few products that share
 * the bookmark's exact date. (A plain top-level $or would make MongoDB plan
 * two separate index scans and merge them.)
 */
export function cursorFilter(cursor: Cursor): Record<string, unknown> {
  return {
    createdAt: { $lte: cursor.createdAt },
    $and: [
      {
        $or: [
          { createdAt: { $lt: cursor.createdAt } },
          { _id: { $lt: cursor.id } },
        ],
      },
    ],
  };
}

/** Newest first, with _id as the tie-breaker: matches the indexes. */
export const NEWEST_FIRST = { createdAt: -1, _id: -1 } as const;

/** The answer shape of a cursor page. */
export interface CursorPage<T> {
  data: T[];
  nextCursor: string | null;
  hasMore: boolean;
}

/**
 * Turns "limit + 1" rows into a page: the extra row only tells us there is
 * more (cheaper than counting everything).
 */
export function toCursorPage<T extends { createdAt?: unknown; _id?: unknown }>(
  rows: T[],
  limit: number,
): CursorPage<T> {
  const hasMore = rows.length > limit;
  const data = hasMore ? rows.slice(0, limit) : rows;
  const last = data[data.length - 1];
  const nextCursor =
    hasMore && last
      ? encodeCursor({
          createdAt: new Date(last.createdAt as string | Date),
          id: new Types.ObjectId(String(last._id)),
        })
      : null;
  return { data, nextCursor, hasMore };
}
