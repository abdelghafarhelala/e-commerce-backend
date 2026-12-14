import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Connection, Model } from 'mongoose';
import {
  PAYMENT_PROVIDER,
  type PaymentProvider,
} from '../payments/payment-provider';
import { OPEN_PAYMENT_STATUSES } from '../payments/payment-state';
import { Payment, PaymentDocument } from '../payments/schemas/payment.schema';
import { WebhookEventResult } from '../payments/schemas/webhook-event.schema';
import { DEADLINE_REASON, OrderStatus } from './order-state';
import { OrdersService, SYSTEM_ACTOR } from './orders.service';
import { PaymentEventsService } from './payment-events.service';
import { Order, OrderDocument } from './schemas/order.schema';

/**
 * Background jobs for card payments. The methods take `now` so tests can
 * move the clock instead of waiting 15 minutes.
 *
 * ⚠️ @Cron runs in EVERY copy of the app: with 3 servers, 3 jobs run at
 * once. They're safe (every change has the expected status in its filter),
 * just wasteful. Phase 5 moves this to a queue with one worker.
 */
@Injectable()
export class PaymentJobsService {
  private readonly logger = new Logger(PaymentJobsService.name);
  private readonly enabled: boolean;
  private readonly reconcileAfterMs: number;
  private releasing = false;
  private reconciling = false;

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
    this.enabled = String(config.get('JOBS_ENABLED')) !== 'false';
    this.reconcileAfterMs =
      Number(config.getOrThrow('PAYMENT_RECONCILE_AFTER_MINUTES')) * 60_000;
  }

  @Cron(CronExpression.EVERY_MINUTE)
  async releaseExpiredCron() {
    if (!this.enabled || this.releasing) {
      return; // off, or the previous run is still going
    }
    this.releasing = true;
    try {
      const n = await this.releaseExpired();
      if (n) {
        this.logger.log(`released ${n} unpaid order(s)`);
      }
    } finally {
      this.releasing = false;
    }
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

  @Cron(CronExpression.EVERY_5_MINUTES)
  async reconcileCron() {
    if (!this.enabled || this.reconciling) {
      return;
    }
    this.reconciling = true;
    try {
      const n = await this.reconcile();
      if (n) {
        this.logger.log(`reconciled ${n} payment(s)`);
      }
    } finally {
      this.reconciling = false;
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
      })
      .sort({ createdAt: 1 })
      .limit(batch)
      .lean()
      .exec();

    let changed = 0;
    for (const payment of stale) {
      try {
        const event = await this.provider.fetchStatus(payment.providerRef);
        if (!event || event.status === 'pending') {
          continue; // nothing final yet: ask again next run
        }
        const outcome = await this.paymentEvents.handle(
          this.provider.name,
          {
            ...event,
            providerRef: payment.providerRef,
            eventId: `reconcile:${payment.providerRef}:${event.status}`,
          },
          { source: 'reconciliation', event },
        );
        if (outcome.result === WebhookEventResult.Processed) {
          changed++;
        }
      } catch (error) {
        this.logger.warn(
          `reconcile of ${payment.providerRef} failed: ${String(error)}`,
        );
      }
    }
    return changed;
  }
}
