import { Model, Types } from 'mongoose';
import { createTestApp, TestContext } from './utils/test-app';

/**
 * bug 1.2: operations that write several documents must be all-or-nothing.
 */
describe('Products transactions (e2e)', () => {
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
  afterEach(() => jest.restoreAllMocks());
  afterAll(() => t.close());

  const auth = () => ({ Authorization: `Bearer ${token}` });
  const products = () => t.getModel<{ slug: string }>('Product');
  const variants = () => t.getModel<{ stock: number }>('ProductVariant');

  it('create: a failing 2nd variant leaves NO half-created product behind', async () => {
    // An existing product that owns the SKU "TAKEN-SKU".
    await t
      .http()
      .post('/products')
      .set(auth())
      .send({
        name: 'Existing',
        category: categoryId,
        variants: [{ sku: 'TAKEN-SKU', price: 1000, stock: 1 }],
      })
      .expect(201);

    // New product: variant 1 is fine, variant 2 reuses the taken SKU.
    const body = {
      name: 'Half Product',
      slug: 'half-product',
      category: categoryId,
      variants: [
        { sku: 'NEW-SKU-1', price: 1000, stock: 5, options: { size: 'S' } },
        { sku: 'TAKEN-SKU', price: 1000, stock: 5, options: { size: 'M' } },
      ],
    };
    await t.http().post('/products').set(auth()).send(body).expect(409);

    expect(await products().countDocuments({ slug: 'half-product' })).toBe(0);
    expect(await variants().countDocuments({ sku: 'NEW-SKU-1' })).toBe(0);
    const movements = t.getModel('InventoryMovement');
    expect(await movements.countDocuments()).toBe(1); // only "Existing"'s initial stock

    // And the client can simply retry with a valid SKU (no "Slug already exists").
    body.variants[1].sku = 'NEW-SKU-2';
    await t.http().post('/products').set(auth()).send(body).expect(201);
  });

  it('adjustInventory: if writing the movement fails, stock does not change', async () => {
    const res = await t
      .http()
      .post('/products')
      .set(auth())
      .send({
        name: 'Ledger Product',
        category: categoryId,
        price: 1000,
        stock: 10,
      })
      .expect(201);
    const variantId = res.body.data.variants[0].id as string;

    const movementModel = t.getModel('InventoryMovement') as Model<unknown>;
    jest
      .spyOn(movementModel, 'create')
      .mockRejectedValueOnce(new Error('simulated crash after stock update'));

    await t
      .http()
      .post(`/products/variants/${variantId}/inventory/adjust`)
      .set(auth())
      .send({ quantity: -3 })
      .expect(500);

    const variant = await variants().findById(variantId).lean();
    expect(variant?.stock).toBe(10);
    expect(
      await movementModel.countDocuments({
        variant: new Types.ObjectId(variantId),
      }),
    ).toBe(1);
  });

  it('remove (draft): if deleting the product fails, its variants are not deleted', async () => {
    const res = await t
      .http()
      .post('/products')
      .set(auth())
      .send({
        name: 'Draft Product',
        category: categoryId,
        price: 1000,
        stock: 0,
      })
      .expect(201);
    const productId = res.body.data.id as string;

    jest.spyOn(products(), 'findByIdAndDelete').mockImplementationOnce(() => {
      throw new Error('simulated crash between the two deletes');
    });

    await t.http().delete(`/products/${productId}`).set(auth()).expect(500);

    expect(await products().countDocuments({ _id: productId })).toBe(1);
    expect(
      await variants().countDocuments({
        product: new Types.ObjectId(productId),
      }),
    ).toBe(1);
  });
});
