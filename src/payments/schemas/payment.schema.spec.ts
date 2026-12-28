import { model, Types } from 'mongoose';
import { PaymentSchema } from './payment.schema';

describe('Payment schema', () => {
  const PaymentModel = model('PaymentSchemaSpec', PaymentSchema);
  const problems = (provider: string) =>
    Object.keys(
      new PaymentModel({
        order: new Types.ObjectId(),
        orderNumber: 'ORD-2026-000001',
        provider,
        providerRef: 'cs_1',
        amount: 100,
        currency: 'EGP',
        checkoutUrl: 'https://pay.test',
        idempotencyKey: 'k',
      }).validateSync()?.errors ?? {},
    );

  it('old payments of XPay (we left it) can still be read and saved', () => {
    expect(problems('paymob')).toEqual([]);
    expect(problems('xpay')).toEqual([]);
    expect(problems('stripe')).toEqual(['provider']);
  });
});
