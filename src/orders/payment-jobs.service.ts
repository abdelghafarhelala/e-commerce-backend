import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import {
  PAYMENT_PROVIDER,
  type PaymentProvider,
} from '../payments/payment-provider';
import {
  OPEN_PAYMENT_STATUSES,
  PaymentStatus,
} from '../payments/payment-state';
import { Payment, PaymentDocument } from '../payments/schemas/payment.schema';
import { WebhookEventResult } from '../payments/schemas/webhook-event.schema';
import { DEADLINE_REASON, OrderStatus } from './order-state';
import { OrdersService, SYSTEM_ACTOR } from './orders.service';
import {
  ASK_ABOUT_VOUCHER_EVERY_MS,
  PaymentEventsService,
} from './payment-events.service';
import { Order, OrderDocument } from './schemas/order.schema';

const HINT_EVERY_MS = 3000;

/**
 * Background jobs for card payments. The methods take `now` so tests can
 * move the clock instead of waiting 15 minutes.
 *
 * Who calls them: the maintenance queue (src/jobs/schedules.service.ts).
 * Each tick is ONE job taken by ONE worker, however many servers run.
 * (Phase 4 used @Cron, which ran in every copy of the app.)
 */
@Injectable()
export class PaymentJobsService {
  private readonly logger = new Logger(PaymentJobsService.name);
  private readonly reconcileAfterMs: number;

  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    @InjectModel(Payment.name)
    private readonly paymentModel: Model<PaymentDocument>,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    private readonly ordersService: OrdersService,
    private readonly paymentEvents: PaymentEventsService,
    config: ConfigService,
  ) {
    this.reconcileAfterMs =
      Number(config.getOrThrow('PAYMENT_RECONCILE_AFTER_MINUTES')) * 60_000;
  }

  /** Cancels unpaid card orders past their deadline. Returns how many. */
  async releaseExpired(now = new Date(), batch = 100): Promise<number> {
    const due = await this.orderModel
      .find(
        { status: OrderStatus.AwaitingPayment, paymentDeadline: { $lt: now } },
        { _id: 1 },
      )
      .sort({ paymentDeadline: 1 })
      .limit(batch)
      .lean()
      .exec();

    let released = 0;
    for (const { _id } of due) {
      // She may have paid, and the message about it got lost.
      await this.askAboutOrder(_id, now);
      try {
        const done = await this.connection.transaction(async (session) => {
          // Re-read inside the transaction: it may have been paid meanwhile.
          const order = await this.orderModel
            .findById(_id)
            .session(session)
            .exec();
          if (order?.status !== OrderStatus.AwaitingPayment) {
            return false;
          }
          // Phase 3's cancel logic: ONE "give the stock back" routine.
          await this.ordersService.cancelInTransaction(
            order,
            SYSTEM_ACTOR,
            DEADLINE_REASON,
            session,
          );
          return true;
        });
        if (done) {
          released++;
        }
      } catch (error) {
        // One bad order must not stop the others; it's retried next run.
        this.logger.warn(`release of ${String(_id)} failed: ${String(error)}`);
      }
    }
    return released;
  }

  private async askAboutOrder(order: Types.ObjectId, now: Date) {
    const attempts = await this.paymentModel
      .find({
        order,
        provider: this.provider.name,
        // "Failed" too: after a refused card she can try another one on the
        // same page.
        status: { $in: [...OPEN_PAYMENT_STATUSES, PaymentStatus.Failed] },
      })
      .lean()
      .exec();
    for (const payment of attempts) {
      await this.ask(payment, now);
    }
  }

  /**
   * Webhooks get lost (deploys, tunnel URL changed, provider incidents).
   * Ask the provider about attempts that have been open too long, and push
   * the answer through THE SAME processing as a webhook. Its eventId is
   * fixed per (payment, status): running twice changes nothing, and the
   * real webhook arriving later is ignored by the payment state machine.
   * Returns how many payments changed.
   */
  async reconcile(now = new Date(), batch = 100): Promise<number> {
    const stale = await this.paymentModel
      .find({
        provider: this.provider.name,
        status: { $in: OPEN_PAYMENT_STATUSES },
        createdAt: { $lt: new Date(now.getTime() - this.reconcileAfterMs) },
        // Waiting for a kiosk can take a day: those not every 5 minutes.
        $or: [{ askAgainAt: null }, { askAgainAt: { $lte: now } }],
      })
      .sort({ createdAt: 1 })
      .limit(batch)
      .lean()
      .exec();

    let changed = 0;
    for (const payment of stale) {
      if (await this.ask(payment, now)) {
        changed++;
      }
    }
    return changed;
  }

  /**
   * Somebody says that there is news about this payment. Anybody can say so:
   * we only ask the provider, about payments we wait for, and not more often
   * than every few seconds. A lost one is found by reconcile() later.
   */
  async askNow(providerRef: string, now = new Date()): Promise<boolean> {
    const payment = await this.paymentModel
      .findOneAndUpdate(
        {
          provider: this.provider.name,
          providerRef,
          status: { $in: [...OPEN_PAYMENT_STATUSES, PaymentStatus.Failed] },
          $or: [
            { hintedAt: null },
            { hintedAt: { $lte: new Date(now.getTime() - HINT_EVERY_MS) } },
          ],
        },
        { $set: { hintedAt: now } },
      )
      .lean()
      .exec();
    return payment ? this.ask(payment, now) : false;
  }

  /** One question to the provider. true: something changed. */
  private async ask(
    payment: Payment & { _id: Types.ObjectId },
    now: Date,
  ): Promise<boolean> {
    const { providerRef } = payment;
    try {
      const event = await this.provider.fetchStatus(providerRef);
      // She got a number, and we were never told.
      const isNewVoucher =
        !!event?.voucher && payment.status === PaymentStatus.Created;
      if (!event || (event.status === 'pending' && !isNewVoucher)) {
        if (payment.voucher) {
          await this.paymentModel.updateOne(
            { _id: payment._id },
            {
              $set: {
                askAgainAt: new Date(
                  now.getTime() + ASK_ABOUT_VOUCHER_EVERY_MS,
                ),
              },
            },
          );
        }
        return false; // nothing final yet: ask again next run
      }
      const outcome = await this.paymentEvents.handle(
        this.provider.name,
        {
          ...event,
          providerRef,
          eventId: `reconcile:${providerRef}:${event.status}`,
        },
        { source: 'reconciliation', event },
      );
      return outcome.result === WebhookEventResult.Processed;
    } catch (error) {
      this.logger.warn(`reconcile of ${providerRef} failed: ${String(error)}`);
      return false;
    }
  }
}
