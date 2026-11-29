import { Types } from 'mongoose';
import { createTestApp, TestContext } from './utils/test-app';

describe('Inventory (e2e)', () => {
  let t: TestContext;
  let token: string;
  let categoryId: string;

  beforeAll(async () => {
    t = await createTestApp();
  });
  beforeEach(async () => {
    await t.resetDb();
    token = await t.loginAsAdmin();
    categoryId = await t.createCategory(token);
  });
  afterAll(() => t.close());

  const auth = () => ({ Authorization: `Bearer ${token}` });

  /** Creates a product with one default variant and returns the variant id. */
  async function createVariantWithStock(stock: number): Promise<string> {
    const res = await t
      .http()
      .post('/products')
      .set(auth())
      .send({
        name: `Race Product ${Date.now()}`,
        category: categoryId,
        price: 10000,
        stock,
      })
      .expect(201);
    return res.body.data.variants[0].id as string;
  }

  const adjust = (variantId: string, quantity: number) =>
    t
      .http()
      .post(`/products/variants/${variantId}/inventory/adjust`)
      .set(auth())
      .send({ quantity, reason: 'race test' });

  describe('bug 1.1: concurrent stock changes must not oversell', () => {
    it('20 parallel -1 on stock 10 => exactly 10 succeed, stock 0, ledger matches', async () => {
      const variantId = await createVariantWithStock(10);

      const results = await Promise.all(
        Array.from({ length: 20 }, () => adjust(variantId, -1)),
      );
      const succeeded = results.filter((r) => r.status === 201).length;
      const rejected = results.filter((r) => r.status === 400).length;

      const variant = await t
        .getModel<{ stock: number }>('ProductVariant')
        .findById(variantId)
        .lean();
      const movements = await t
        .getModel<{ quantity: number }>('InventoryMovement')
        .find({ variant: new Types.ObjectId(variantId) })
        .lean();
      const ledgerSum = movements.reduce((sum, m) => sum + m.quantity, 0);

      // eslint-disable-next-line no-console
      console.log({
        succeeded,
        rejected,
        finalStock: variant?.stock,
        movements: movements.length,
        ledgerSum,
      });

      expect(succeeded).toBe(10);
      expect(rejected).toBe(10);
      expect(variant?.stock).toBe(0);
      // 1 initial purchase (+10) + 10 sales (-1 each)
      expect(movements).toHaveLength(11);
      expect(ledgerSum).toBe(variant?.stock);
    });

    it('rejects a decrease larger than the stock and changes nothing', async () => {
      const variantId = await createVariantWithStock(3);
      await adjust(variantId, -5).expect(400);
      const variant = await t
        .getModel<{ stock: number }>('ProductVariant')
        .findById(variantId)
        .lean();
      expect(variant?.stock).toBe(3);
    });

    it('returns 404 for an unknown variant', async () => {
      await adjust('64b000000000000000000000', -1).expect(404);
    });
  });
});
