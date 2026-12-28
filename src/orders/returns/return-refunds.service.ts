import { Inject, Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { OutboxService } from '../../outbox/outbox.service';
import {
  PAYMENT_PROVIDER,
  type PaymentEvent,
  type PaymentProvider,
} from '../../payments/payment-provider';
import { PaymentStatus } from '../../payments/payment-state';
import {
  Payment,
  PaymentDocument,
} from '../../payments/schemas/payment.schema';
import { OrderPaymentStatus } from '../order-state';
import { tellRefund } from '../refund-news';
import { Order, OrderDocument } from '../schemas/order.schema';
import { RefundStatus, RefundVia } from './return-state';
import { ReturnRequest, ReturnRequestDocument } from './return.schema';

/** Longer than a question to the payment company can take. */
const ASKING_MS = 60_000;

/** The card money of a return: a PART of what she paid for the order. */
@Injectable()
export class ReturnRefundsService {
  private readonly logger = new Logger(ReturnRefundsService.name);

  constructor(
    @InjectModel(ReturnRequest.name)
    private readonly returns: Model<ReturnRequestDocument>,
    @InjectModel(Payment.name)
    private readonly payments: Model<PaymentDocument>,
    @InjectModel(Order.name) private readonly orders: Model<OrderDocument>,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    private readonly outbox: OutboxService,
    private readonly moduleRef: ModuleRef,
  ) {}

  /**
   * After our own commit. false: no answer; it stays "pending" and an admin
   * asks again. The key is the number of the return: asked ten times, the
   * money goes back once. And two clicks at the same moment ask once: not
   * every company knows such keys.
   */
  async askProvider(returnNumber: string): Promise<boolean> {
    const now = new Date();
    const one = await this.returns
      .findOneAndUpdate(
        {
          returnNumber,
          'refund.status': RefundStatus.Pending,
          $or: [
            { 'refund.askedAt': null },
            { 'refund.askedAt': { $lt: new Date(now.getTime() - ASKING_MS) } },
          ],
        },
        { $set: { 'refund.askedAt': now } },
        { returnDocument: 'after' },
      )
      .exec();
    if (!one) return true; // done, or being asked right now
    try {
      const payment = await this.payments
        .findOne({ order: one.order, status: PaymentStatus.Succeeded })
        .sort({ lastEventAt: 1 })
        .lean()
        .exec();
      if (!payment?.providerTransactionId) {
        throw new Error('no payment to refund');
      }
      const { refundId, event } = await this.provider.refund({
        providerTransactionId: payment.providerTransactionId,
        amount: one.refund.amount,
        alreadyRefunded: await this.sumDone(one.order),
        idempotencyKey: `return:${returnNumber}`,
      });
      if (refundId) {
        await this.returns
          .updateOne(
            { returnNumber, 'refund.providerRefundId': null },
            { $set: { 'refund.providerRefundId': refundId } },
          )
          .exec();
      }
      await tellRefund(this.moduleRef, this.provider.name, event);
      return true;
    } catch (error) {
      await this.returns
        .updateOne({ returnNumber }, { $set: { 'refund.askedAt': null } })
        .exec();
      this.logger.error(`refund of ${returnNumber} failed: ${String(error)}`);
      return false;
    }
  }

  /**
   * "Refunded", says the payment company. Is it about a return?
   *
   * - Its id is known: that one. (The same refund is often told twice, as
   *   "created" and as "updated".)
   * - The news was faster than the answer to our question, so we don't have
   *   the id yet: the oldest return that waits for exactly this amount.
   *
   * null: not about a return.
   */
  async onRefunded(
    payment: PaymentDocument,
    event: PaymentEvent,
    session: ClientSession,
  ): Promise<{ note: string; isNew: boolean } | null> {
    const refundId = event.refundId ?? null;
    const ofOrder = { order: payment.order, 'refund.via': RefundVia.Card };
    const known =
      refundId &&
      (await this.returns
        .findOne({ ...ofOrder, 'refund.providerRefundId': refundId })
        .session(session)
        .exec());
    const found =
      known ||
      (await this.returns
        .findOne({
          ...ofOrder,
          'refund.status': RefundStatus.Pending,
          'refund.providerRefundId': null,
          'refund.amount': event.amount,
        })
        .sort({ createdAt: 1 })
        .session(session)
        .exec());
    if (!found) return null;
    const { returnNumber, refund } = found;
    if (refund.status === RefundStatus.Done) {
      return { note: `${returnNumber} is already refunded`, isNew: false };
    }
    if (refund.amount !== event.amount) return null;
    await this.finish(found, refundId, session);
    await this.closePayment(payment, session);
    return { note: `refund of ${returnNumber}`, isNew: true };
  }

  /** The money is with her (or on its way from her bank): tell her. */
  async finish(
    { returnNumber, _id }: ReturnRequestDocument,
    refundId: string | null,
    session: ClientSession,
  ): Promise<void> {
    await this.returns
      .updateOne(
        { _id },
        {
          $set: {
            'refund.status': RefundStatus.Done,
            ...(refundId && { 'refund.providerRefundId': refundId }),
          },
        },
        { session },
      )
      .exec();
    await this.outbox.add(
      'return.refunded',
      { returnNumber },
      session,
      `return.refunded:${returnNumber}`,
    );
  }

  /** What went back to her card or wallet already. */
  private async sumDone(
    order: Types.ObjectId,
    session: ClientSession | null = null,
  ): Promise<number> {
    const [sum] = await this.returns
      .aggregate<{ total: number }>([
        {
          $match: {
            order,
            'refund.via': RefundVia.Card,
            'refund.status': RefundStatus.Done,
          },
        },
        { $group: { _id: null, total: { $sum: '$refund.amount' } } },
      ])
      .session(session)
      .exec();
    return sum?.total ?? 0;
  }

  /** All she paid went back, in one part or in many: the order says so. */
  private async closePayment(payment: PaymentDocument, session: ClientSession) {
    if ((await this.sumDone(payment.order, session)) < payment.amount) return;
    await this.payments
      .updateOne(
        { _id: payment._id, status: PaymentStatus.Succeeded },
        { $set: { status: PaymentStatus.Refunded, lastEventAt: new Date() } },
        { session },
      )
      .exec();
    await this.orders
      .updateOne(
        { _id: payment.order, paymentStatus: OrderPaymentStatus.Paid },
        { $set: { paymentStatus: OrderPaymentStatus.Refunded } },
        { session },
      )
      .exec();
  }
}
