import { HttpStatus } from '@nestjs/common';
import { Types } from 'mongoose';
import { ApiException } from '../errors/api-exception';
import { cursorFilter, decodeCursor, encodeCursor } from './cursor';

/** Phase 6, Step 4: the "bookmark" for cursor pagination. */
describe('cursor', () => {
  const createdAt = new Date('2026-03-01T10:00:00.000Z');
  const id = new Types.ObjectId();

  it('decodes what it encodes (same date, same id)', () => {
    const decoded = decodeCursor(encodeCursor({ createdAt, id }));
    expect(decoded.createdAt.toISOString()).toBe(createdAt.toISOString());
    expect(decoded.id.equals(id)).toBe(true);
  });

  it('is a single URL-safe string (no + / = characters)', () => {
    expect(encodeCursor({ createdAt, id })).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it.each([
    ['not base64 at all', '%%%'],
    ['base64 but not JSON', Buffer.from('hello').toString('base64url')],
    [
      'JSON without the fields',
      Buffer.from(JSON.stringify({ a: 1 })).toString('base64url'),
    ],
    [
      'a bad date',
      Buffer.from(
        JSON.stringify({ v: 1, c: 'yesterday', i: id.toHexString() }),
      ).toString('base64url'),
    ],
    [
      'a bad id',
      Buffer.from(
        JSON.stringify({ v: 1, c: createdAt.toISOString(), i: 'nope' }),
      ).toString('base64url'),
    ],
    [
      'an unknown version',
      Buffer.from(
        JSON.stringify({
          v: 99,
          c: createdAt.toISOString(),
          i: id.toHexString(),
        }),
      ).toString('base64url'),
    ],
    ['empty', ''],
  ])('rejects %s with 400 INVALID_CURSOR', (_label, raw) => {
    let error: unknown;
    try {
      decodeCursor(raw);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ApiException);
    const apiError = error as ApiException;
    expect(apiError.getStatus()).toBe(HttpStatus.BAD_REQUEST);
    expect(apiError.getResponse()).toMatchObject({ code: 'INVALID_CURSOR' });
  });

  it('builds "strictly after the bookmark" for newest-first order', () => {
    expect(cursorFilter({ createdAt, id })).toEqual({
      // The range on createdAt lets MongoDB jump inside the index...
      createdAt: { $lte: createdAt },
      // ...and the tie-breaker drops the bookmark itself and anything
      // with the same date that came before it.
      $and: [
        { $or: [{ createdAt: { $lt: createdAt } }, { _id: { $lt: id } }] },
      ],
    });
  });
});
