import { Inject, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { PAYMENT_PROVIDER, type PaymentProvider } from './payment-provider';
import { OPEN_PAYMENT_STATUSES, PaymentStatus } from './payment-state';
import { Payment, PaymentDocument } from './schemas/payment.schema';

const isDuplicateKey = (error: unknown) =>
  (error as { code?: number } | null)?.code === 11000;

export interface PayableOrder {
  _id: Types.ObjectId;
  orderNumber: string;
  total: number;
  currency: string;
}

/** Payment ATTEMPTS: starting them at the provider and finding them again. */
@Injectable()
export class PaymentAttemptsService {
  constructor(
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    @InjectModel(Payment.name)
    private readonly paymentModel: Model<PaymentDocument>,
  ) {}

  /**
   * Idempotent: the same (order, key) always gives the same attempt, and the
   * key is passed on so the PROVIDER doesn't create two sessions either.
   * Never call this inside a transaction (it's an HTTP call).
   * Throws PaymentProviderError when the provider is down.
   */
  async start(
    order: PayableOrder,
    customer: { name: string; email: string; phone: string },
    key: string,
  ): Promise<{ payment: PaymentDocument; created: boolean }> {
    const existing = await this.paymentModel
      .findOne({ order: order._id, idempotencyKey: key })
      .exec();
    if (existing) {
      return { payment: existing, created: false };
    }
    const session = await this.provider.createPayment({
      orderNumber: order.orderNumber,
      amount: order.total,
      currency: order.currency,
      customer,
      idempotencyKey: `${order.orderNumber}:${key}`,
    });
    try {
      const payment = await this.paymentModel.create({
        order: order._id,
        orderNumber: order.orderNumber,
        provider: this.provider.name,
        providerRef: session.providerRef,
        amount: order.total,
        currency: order.currency,
        checkoutUrl: session.checkoutUrl,
        idempotencyKey: key,
      });
      return { payment, created: true };
    } catch (error) {
      // Two identical requests raced: the provider gave both the same
      // session (same idempotency key), and only one insert won.
      if (isDuplicateKey(error)) {
        const winner = await this.paymentModel
          .findOne({ order: order._id, idempotencyKey: key })
          .exec();
        if (winner) {
          return { payment: winner, created: false };
        }
      }
      throw error;
    }
  }

  latestFor(orderId: Types.ObjectId): Promise<PaymentDocument | null> {
    return this.paymentModel
      .findOne({ order: orderId })
      .sort({ createdAt: -1, _id: -1 })
      .exec();
  }

  /** The order no longer accepts money: close every attempt still open. */
  async expireOpen(orderId: Types.ObjectId, session: ClientSession) {
    await this.paymentModel.updateMany(
      { order: orderId, status: { $in: OPEN_PAYMENT_STATUSES } },
      { $set: { status: PaymentStatus.Expired } },
      { session },
    );
  }
}
