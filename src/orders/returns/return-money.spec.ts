import {
  refundFor,
  refundWithDelivery,
  type RefundableOrder,
} from './return-money';
import { ReturnReason } from './return-state';

const order = (over: Partial<RefundableOrder> = {}): RefundableOrder => ({
  items: [
    { variant: 'a', quantity: 3, lineTotal: 10000 },
    { variant: 'b', quantity: 1, lineTotal: 5001 },
  ],
  subtotal: 15001,
  couponDiscount: 0,
  shippingFee: 5000,
  ...over,
});

describe('refundFor', () => {
  it('what she paid for these pieces, and not the delivery', () => {
    expect(refundFor(order(), 'b', 0, 1)).toBe(5001);
    expect(refundFor(order(), 'a', 0, 3)).toBe(10000);
  });

  it('piece by piece is the same money as all at once', () => {
    const one = [0, 1, 2].map((already) => refundFor(order(), 'a', already, 1));
    expect(one.reduce((sum, amount) => sum + amount, 0)).toBe(10000);
    expect(one.every(Number.isInteger)).toBe(true);
  });

  it('a coupon: its share comes off every piece, to the last piaster', () => {
    const with10 = order({ couponDiscount: 1501 });
    const all =
      refundFor(with10, 'a', 0, 1) +
      refundFor(with10, 'a', 1, 2) +
      refundFor(with10, 'b', 0, 1);
    expect(all).toBe(15001 - 1501);
    expect(refundFor(with10, 'b', 0, 1)).toBeLessThan(5001);
  });

  it('nothing was paid: nothing goes back', () => {
    expect(refundFor(order({ couponDiscount: 15001 }), 'a', 0, 3)).toBe(0);
    expect(
      refundFor(
        order({
          items: [{ variant: 'a', quantity: 1, lineTotal: 0 }],
          subtotal: 0,
        }),
        'a',
        0,
        1,
      ),
    ).toBe(0);
  });

  it('not in this order: an error, never a guess', () => {
    expect(() => refundFor(order(), 'c', 0, 1)).toThrow();
    expect(() => refundFor(order(), 'b', 1, 1)).toThrow();
  });
});

describe('refundWithDelivery', () => {
  const back = (variant: string, quantity: number, reason: ReturnReason) => ({
    item: { variant },
    quantity,
    reason,
  });
  const { Broken, NotAsShown, ChangedMind } = ReturnReason;

  it('the whole order broken or wrong: the delivery too, with the last piece', () => {
    const first = back('a', 3, Broken);
    expect(refundWithDelivery(order(), [], first)).toBe(10000);
    expect(refundWithDelivery(order(), [first], back('b', 1, NotAsShown))).toBe(
      5001 + 5000,
    );
  });

  it('she kept one, or changed her mind about one: not the delivery', () => {
    expect(refundWithDelivery(order(), [], back('b', 1, Broken))).toBe(5001);
    expect(
      refundWithDelivery(
        order(),
        [back('a', 3, ChangedMind)],
        back('b', 1, Broken),
      ),
    ).toBe(5001);
  });
});

it('the gift wrap goes back like the delivery: only when all was our mistake', () => {
  const wrapped = order({ giftWrap: { price: 2500 } });
  const before = [
    { item: { variant: 'a' }, quantity: 3, reason: ReturnReason.Broken },
  ];
  const last = { item: { variant: 'b' }, quantity: 1 };
  expect(
    refundWithDelivery(wrapped, before, {
      ...last,
      reason: ReturnReason.Broken,
    }),
  ).toBe(5001 + 5000 + 2500);
  expect(
    refundWithDelivery(wrapped, before, {
      ...last,
      reason: ReturnReason.TooSmall,
    }),
  ).toBe(5001);
});
