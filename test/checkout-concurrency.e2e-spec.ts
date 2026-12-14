import { Types } from 'mongoose';
import { shopHelpers } from './utils/shop';
import { createTestApp, TestContext } from './utils/test-app';

/**
 * The "done when" of Phase 3 in the roadmap:
 * 50 shoppers check out at the same moment, product stock 10.
 */
describe('Checkout under concurrency (e2e)', () => {
  let t: TestContext;

  beforeAll(async () => {
    t = await createTestApp();
    await t.resetDb();
  });
  afterAll(() => t.close());

  it('50 parallel checkouts on stock 10 => exactly 10 orders, stock 0, ledger matches', async () => {
    const shop = shopHelpers(t);
    await shop.init();
    const product = await shop.product({ stock: 10, price: 10000 });

    const shoppers: Awaited<ReturnType<typeof shop.shopper>>[] = [];
    for (let i = 0; i < 50; i++) {
      const s = await shop.shopper();
      await shop.addToCart(s.token, product.variantId, 1);
      shoppers.push(s);
    }
    const expectedTotal = 15000; // 10000 + 5000 shipping

    const started = Date.now();
    const results = await Promise.all(
      shoppers.map((s) =>
        shop.checkout(s.token, { addressId: s.addressId, expectedTotal }),
      ),
    );
    const seconds = ((Date.now() - started) / 1000).toFixed(1);

    const created = results.filter((r) => r.status === 201);
    const refused = results.filter((r) => r.status === 409);
    const codes = new Set(refused.map((r) => r.body.code as string));
    console.log({
      seconds,
      created: created.length,
      refused: refused.length,
      refusedCodes: [...codes],
      other: results
        .filter((r) => ![201, 409].includes(r.status))
        .map((r) => r.status),
    });

    expect(created).toHaveLength(10);
    expect(refused).toHaveLength(40);
    // Losers either saw the empty stock while recomputing the cart
    // (CART_NOT_READY) or lost inside the transaction (OUT_OF_STOCK).
    for (const code of codes) {
      expect(['OUT_OF_STOCK', 'CART_NOT_READY']).toContain(code);
    }

    const variant = await t
      .getModel<{ stock: number }>('ProductVariant')
      .findById(product.variantId)
      .lean();
    expect(variant?.stock).toBe(0);

    const movements = await t
      .getModel<{ type: string; quantity: number }>('InventoryMovement')
      .find({ variant: new Types.ObjectId(product.variantId) })
      .lean();
    expect(movements.filter((m) => m.type === 'sale')).toHaveLength(10);
    const ledger = movements.reduce((sum, m) => sum + m.quantity, 0);
    expect(ledger).toBe(0); // +10 initial purchase, -10 sales

    expect(await t.getModel('Order').countDocuments()).toBe(10);
    const numbers = new Set(created.map((r) => r.body.data.orderNumber));
    expect(numbers.size).toBe(10);

    // Winners' carts are empty; losers keep theirs.
    const carts = await t.getModel<any>('Cart').find().lean();
    const nonEmpty = carts.filter((c: any) => c.items.length > 0);
    expect(nonEmpty).toHaveLength(40);
  }, 180_000);
});
