import { OutboxRelayService } from '../src/outbox/outbox-relay.service';
import { drainQueues, fakeEmails } from './utils/jobs';
import { shopHelpers } from './utils/shop';
import { createTestApp, type TestContext } from './utils/test-app';

/**
 * Phase 5, Step 7: tell the admin when stock CROSSES the threshold
 * (default 5), not on every sale below it.
 */
describe('Low-stock alerts (e2e)', () => {
  let t: TestContext;
  let shop: ReturnType<typeof shopHelpers>;

  beforeAll(async () => {
    t = await createTestApp();
    shop = shopHelpers(t);
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await t.resetDb();
    await shop.init();
    fakeEmails(t.app).reset();
  });

  const alerts = () =>
    t.getModel<any>('OutboxMessage').find({ type: 'stock.low' }).lean();

  async function buy(variantId: string, quantity: number) {
    const s = await shop.shopper();
    await shop.addToCart(s.token, variantId, quantity);
    await shop
      .checkout(s.token, {
        addressId: s.addressId,
        expectedTotal: await shop.shownTotal(s.token),
      })
      .expect(201);
  }

  it('alerts once when stock crosses the threshold, not on every sale below it', async () => {
    const p = await shop.product({ stock: 7, name: 'Blue Mug' });
    await buy(p.variantId, 1); // 6: still fine
    expect(await alerts()).toHaveLength(0);
    await buy(p.variantId, 1); // 5: crossed
    await buy(p.variantId, 1); // 4: already low, no new alert
    await buy(p.variantId, 3); // 1
    expect(await alerts()).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({ variantId: p.variantId, stock: 5 }),
      }),
    ]);
  });

  it('a big order jumping past the threshold also counts', async () => {
    const p = await shop.product({ stock: 20 });
    await buy(p.variantId, 18);
    expect((await alerts())[0].payload).toMatchObject({ stock: 2 });
  });

  it('restocking above the threshold re-arms the alert', async () => {
    const p = await shop.product({ stock: 6 });
    await buy(p.variantId, 1); // 5 -> alert 1
    await t
      .http()
      .post(`/products/variants/${p.variantId}/inventory/adjust`)
      .set(shop.admin())
      .send({ quantity: 10 }) // 15
      .expect(201);
    await buy(p.variantId, 11); // 4 -> alert 2
    expect((await alerts()).map((a) => a.payload.stock)).toEqual([5, 4]);
  });

  it('the admins get an email naming the product, SKU and what is left', async () => {
    const p = await shop.product({ stock: 6, name: 'Blue Mug' });
    await buy(p.variantId, 1);
    await t.app.get(OutboxRelayService).relayPending();
    await drainQueues(t.app);

    const toAdmins = fakeEmails(t.app).sent.filter(
      // ADMIN_ALERT_EMAILS in tests. They hear of the new order too.
      (e) => e.to === 'alerts@shop.test' && !e.subject.startsWith('New order'),
    );
    expect(toAdmins).toHaveLength(1);
    expect(toAdmins[0].subject).toBe('Low stock: Blue Mug (5 left)');
    expect(toAdmins[0].text).toMatch(/SKU/);
  });
});
