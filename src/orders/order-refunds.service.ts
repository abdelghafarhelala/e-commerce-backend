import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  PAYMENT_PROVIDER,
  type PaymentProvider,
} from '../payments/payment-provider';
import { PaymentStatus } from '../payments/payment-state';
import { Payment, PaymentDocument } from '../payments/schemas/payment.schema';
import { Order, OrderDocument } from './schemas/order.schema';

/** Talking to the provider about refunds. Always AFTER our own commit. */
@Injectable()
export class OrderRefundsService {
  private readonly logger = new Logger(OrderRefundsService.name);

  constructor(
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    @InjectModel(Payment.name)
    private readonly paymentModel: Model<PaymentDocument>,
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
  ) {}

  /**
   * Asks the provider to refund the order's successful payment in full.
   * The idempotency key is per ORDER: however many times this is retried,
   * the provider refunds once. "Refunded" is set only by the provider's
   * webhook, never here.
   */
  async requestProviderRefund(orderNumber: string): Promise<void> {
    const order = await this.orderModel.findOne({ orderNumber }).lean().exec();
    const payment = order
      ? await this.paymentModel
          .findOne({ order: order._id, status: PaymentStatus.Succeeded })
          .sort({ lastEventAt: 1 })
          .lean()
          .exec()
      : null;
    if (!payment?.providerTransactionId) {
      throw new Error(`no refundable payment for ${orderNumber}`);
    }
    await this.provider.refund({
      providerTransactionId: payment.providerTransactionId,
      amount: payment.amount,
      idempotencyKey: `refund:${orderNumber}`,
    });
  }

  /** Same, but never throws: for background paths (webhooks, jobs). */
  async tryProviderRefund(orderNumber: string): Promise<boolean> {
    try {
      await this.requestProviderRefund(orderNumber);
      return true;
    } catch (error) {
      // Stays refund_pending: an admin retries with POST .../refund.
      this.logger.error(`refund for ${orderNumber} failed: ${String(error)}`);
      return false;
    }
  }
}
