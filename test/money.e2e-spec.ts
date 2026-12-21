import { Types } from 'mongoose';
import { createTestApp, TestContext } from './utils/test-app';

/**
 * bug 1.3: money is stored in minor units (piasters) and must ALWAYS be an
 * integer, including data written without the API (seed, scripts, shell).
 */
describe('Money as integers (e2e)', () => {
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

  it('the database rejects a decimal price even when the API is bypassed', async () => {
    const variants = t.getModel('ProductVariant');
    await expect(
      variants.create({
        product: new Types.ObjectId(),
        sku: 'DIRECT-DECIMAL',
        price: 150.5,
        stock: 0,
      }),
    ).rejects.toThrow(/integer/);
  });

  it('the database rejects a decimal discount on a product', async () => {
    const products = t.getModel('Product');
    await expect(
      products.create({
        name: 'Decimal discount',
        slug: 'decimal-discount',
        category: new Types.ObjectId(categoryId),
        // Stored as { type, value } since Phase 9: the rule moved with it.
        discount: { type: 'amount', value: 9.99 },
      }),
    ).rejects.toThrow(/integer/);
  });

  it('rejects a percentage discount above 100', async () => {
    const res = await t
      .http()
      .post('/products')
      .set(auth())
      .send({
        name: 'Too generous',
        category: categoryId,
        price: 10000,
        discountType: 'percentage',
        discountValue: 150,
      })
      .expect(400);
    expect(res.body.message).toMatch(/100/);
  });

  it('computes a percentage discount exactly in piasters', async () => {
    // 150.50 EGP with 15% off: cut = floor(15050 * 15 / 100) = 2257 => 12793
    const res = await t
      .http()
      .post('/products')
      .set(auth())
      .send({
        name: 'Exact discount',
        category: categoryId,
        price: 15050,
        discountType: 'percentage',
        discountValue: 15,
      })
      .expect(201);
    expect(res.body.data.variants[0].effectivePrice).toBe(12793);
  });
});
