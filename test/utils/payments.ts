import {
  PAYMENT_PROVIDER,
  type PaidWith,
  PaymentEventStatus,
  type Voucher,
} from '../../src/payments/payment-provider';
import { FakePaymentProvider } from '../../src/payments/providers/fake.provider';
import { shopHelpers } from './shop';
import { TestContext } from './test-app';

/** Phase 4 helpers: card orders, and "being the provider" (signed webhooks). */
export function paymentHelpers(
  t: TestContext,
  shop: ReturnType<typeof shopHelpers>,
) {
  const provider = t.app.get<FakePaymentProvider>(PAYMENT_PROVIDER);

  return {
    provider,

    /** A shopper's card order for `quantity` units of a new product. */
    async cardOrder(
      opts: { stock?: number; quantity?: number; price?: number } = {},
    ) {
      const s = await shop.shopper();
      const p = await shop.product({
        price: opts.price ?? 10000,
        stock: opts.stock ?? 10,
      });
      await shop.addToCart(s.token, p.variantId, opts.quantity ?? 2);
      const expectedTotal = await shop.shownTotal(s.token);
      const res = await shop
        .checkout(s.token, {
          addressId: s.addressId,
          expectedTotal,
          paymentMethod: 'card',
        })
        .expect(201);
      const order = res.body.data;
      return {
        s,
        p,
        order,
        providerRef: order.payment.providerRef as string,
      };
    },

    /** POST a correctly signed webhook, like the provider would. */
    deliver(e: {
      providerRef: string;
      status: PaymentEventStatus;
      amount: number;
      currency?: string;
      eventId?: string;
      refundId?: string;
      voucher?: Voucher;
      method?: PaidWith;
    }) {
      const { rawBody, headers } = provider.webhook(e);
      return t
        .http()
        .post('/payments/webhooks/fake')
        .set(headers)
        .send(rawBody.toString());
    },

    order: (orderNumber: string) =>
      t.getModel<any>('Order').findOne({ orderNumber }).lean(),
    payment: (providerRef: string) =>
      t.getModel<any>('Payment').findOne({ providerRef }).lean(),
    /** Payment events only (checkout also writes order.placed for every order). */
    outbox: () =>
      t
        .getModel<any>('OutboxMessage')
        .find({ type: { $ne: 'order.placed' } })
        .lean(),
    event: (eventId: string) =>
      t.getModel<any>('WebhookEvent').findOne({ eventId }).lean(),
  };
}
