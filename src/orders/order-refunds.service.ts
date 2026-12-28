import {
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { AuditService } from '../audit/audit.service';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model } from 'mongoose';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { ApiException } from '../common/errors/api-exception';
import {
  PAYMENT_PROVIDER,
  type PaymentProvider,
} from '../payments/payment-provider';
import { PaymentStatus } from '../payments/payment-state';
import { Payment, PaymentDocument } from '../payments/schemas/payment.schema';
import {
  canTransition,
  OrderPaymentStatus,
  OrderStatus,
  PaymentMethod,
} from './order-state';
import { OrdersService } from './orders.service';
import { tellRefund } from './refund-news';
import { Order, OrderDocument } from './schemas/order.schema';

/** Talking to the provider about refunds. Always AFTER our own commit. */
@Injectable()
export class OrderRefundsService {
  private readonly logger = new Logger(OrderRefundsService.name);

  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly ordersService: OrdersService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    @InjectModel(Payment.name)
    private readonly paymentModel: Model<PaymentDocument>,
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    private readonly audit: AuditService,
    private readonly moduleRef: ModuleRef,
  ) {}

  /**
   * Admin full refund of a paid card order:
   * 1. ONE transaction: cancel (stock back) if needed + paid -> refund_pending.
   * 2. AFTER the commit: ask the provider (idempotency key per order).
   * 3. The provider's "refunded" (its answer or a webhook) sets
   *    paymentStatus = refunded.
   * Safe to call again (e.g. after a 502): it only repeats step 2.
   */
  async refund(
    orderNumber: string,
    admin: AuthenticatedUser,
    reason?: string,
  ): Promise<OrderDocument> {
    const number = orderNumber.trim().toUpperCase();
    await this.connection.transaction(async (session) => {
      const order = await this.orderModel
        .findOne({ orderNumber: number })
        .session(session)
        .exec();
      if (!order) {
        throw new NotFoundException('Order not found');
      }
      if (order.paymentStatus === OrderPaymentStatus.RefundPending) {
        return; // already decided: just ask the provider again below
      }
      const refundable =
        order.paymentMethod === PaymentMethod.Card &&
        order.paymentStatus === OrderPaymentStatus.Paid &&
        (order.status === OrderStatus.Cancelled ||
          canTransition(order.status, OrderStatus.Cancelled));
      if (!refundable) {
        // Shipped/delivered orders need a returns flow (not in this phase).
        throw new ApiException(
          HttpStatus.CONFLICT,
          'ORDER_NOT_REFUNDABLE',
          'Only paid card orders that can still be cancelled are refundable',
          { status: order.status, paymentStatus: order.paymentStatus },
        );
      }
      if (order.status !== OrderStatus.Cancelled) {
        await this.ordersService.cancelInTransaction(
          order,
          admin,
          reason ?? 'refund',
          session,
        );
      }
      await this.orderModel.updateOne(
        { _id: order._id, paymentStatus: OrderPaymentStatus.Paid },
        { $set: { paymentStatus: OrderPaymentStatus.RefundPending } },
        { session },
      );
      await this.audit.record(
        {
          action: 'order.refund',
          target: { kind: 'order', id: order.orderNumber },
          changes: {
            ...(order.status !== OrderStatus.Cancelled
              ? { status: { from: order.status, to: OrderStatus.Cancelled } }
              : {}),
            paymentStatus: {
              from: OrderPaymentStatus.Paid,
              to: OrderPaymentStatus.RefundPending,
            },
            amount: order.total,
            reason,
          },
        },
        session,
      );
    });

    try {
      await this.requestProviderRefund(number);
    } catch {
      throw new ApiException(
        HttpStatus.BAD_GATEWAY,
        'PAYMENT_PROVIDER_UNAVAILABLE',
        'The refund was recorded but the payment service did not answer. Try again.',
      );
    }
    return this.orderModel.findOne({ orderNumber: number }).orFail().exec();
  }

  /**
   * Asks the provider to refund the order's successful payment in full.
   * The idempotency key is per ORDER: however many times this is retried,
   * the provider refunds once. "Refunded" is set only when the provider
   * says so: in its answer, or later in a webhook.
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
    const { event } = await this.provider.refund({
      providerTransactionId: payment.providerTransactionId,
      amount: payment.amount,
      // Orders with returns can't come here: nothing went back before.
      alreadyRefunded: 0,
      idempotencyKey: `refund:${orderNumber}`,
    });
    await tellRefund(this.moduleRef, this.provider.name, event);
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
