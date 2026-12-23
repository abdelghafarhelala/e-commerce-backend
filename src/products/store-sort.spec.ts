import { Types } from 'mongoose';
import { ApiException } from '../common/errors/api-exception';
import { encodeCursor } from '../common/pagination/cursor';
import {
  decodePriceCursor,
  encodePriceCursor,
  type PriceSort,
  StoreSort,
} from './store-sort';

describe('the bookmark of a list sorted by price', () => {
  const id = new Types.ObjectId();
  const { PriceAsc, PriceDesc } = StoreSort;
  const raw = (inside: unknown) =>
    Buffer.from(JSON.stringify(inside)).toString('base64url');

  it.each([24_950, 0, null])('keeps the price %s and the id', (price) => {
    const text = encodePriceCursor(PriceAsc, { price, id });
    expect(text).toMatch(/^[A-Za-z0-9_-]+$/);
    const back = decodePriceCursor(text, PriceAsc);
    expect(back.price).toBe(price);
    expect(back.id.equals(id)).toBe(true);
  });

  const i = id.toHexString();
  it.each<[string, string, PriceSort]>([
    ['nothing', '', PriceAsc],
    ['not ours', '%%%', PriceAsc],
    ['JSON null', raw(null), PriceAsc],
    [
      'the other order',
      encodePriceCursor(PriceDesc, { price: 1, id }),
      PriceAsc,
    ],
    [
      'newest first',
      encodeCursor({ createdAt: new Date(), id }),
      StoreSort.PriceAsc,
    ],
    ['another version', raw({ v: 2, s: PriceAsc, p: 1, i }), PriceAsc],
    [
      'a question as price',
      raw({ v: 1, s: PriceAsc, p: { $gt: 0 }, i }),
      PriceAsc,
    ],
    ['no price', raw({ v: 1, s: PriceAsc, i }), PriceAsc],
    ['a bad id', raw({ v: 1, s: PriceAsc, p: 1, i: 'nope' }), PriceAsc],
  ])('refuses %s', (_name, text, sort) => {
    expect(() => decodePriceCursor(text, sort)).toThrow(ApiException);
  });
});
