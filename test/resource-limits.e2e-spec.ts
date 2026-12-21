import { shopHelpers } from './utils/shop';
import { createTestApp, type TestContext } from './utils/test-app';

/**
 * Phase 8, Step 9 (OWASP API4, resource consumption): no list answers more
 * than 100 rows at once, whatever ?limit= says. Without a cap,
 * /store/products?limit=1000000 (public, no login) loads the whole catalog
 * and every variant in one request.
 */
let LISTS: string[] = [];
const listsFor = (variantId: string) => [
  '/store/products',
  '/products',
  '/categories',
  '/attributes',
  '/users',
  '/admin/orders',
  '/admin/audit',
  '/admin/coupons',
  '/users/me/reviews',
  '/users/me/wishlist',
  `/products/variants/${variantId}/inventory/movements`,
];

describe('List sizes are capped (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof shopHelpers>;

  beforeAll(async () => {
    t = await createTestApp();
    await t.resetDb();
    shop = shopHelpers(t);
    await shop.init();
    LISTS = listsFor((await shop.product()).variantId);
  });
  afterAll(() => t.close());

  it('?limit=1000000 is refused (400) on every list', async () => {
    const answers: Record<string, number> = {};
    for (const path of LISTS) {
      const res = await t.http().get(`${path}?limit=1000000`).set(shop.admin());
      answers[path] = res.status;
    }
    expect(answers).toEqual(Object.fromEntries(LISTS.map((p) => [p, 400])));
  });

  it('?limit=100 is fine', async () => {
    for (const path of LISTS) {
      const res = await t.http().get(`${path}?limit=100`).set(shop.admin());
      expect({ path, status: res.status }).toEqual({ path, status: 200 });
    }
  });
});
