import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Connection, Model } from 'mongoose';
import { OrderStatus } from './order-state';
import { OrdersService, SYSTEM_ACTOR } from './orders.service';
import { Order, OrderDocument } from './schemas/order.schema';

export const DEADLINE_REASON = 'payment deadline passed';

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
  private releasing = false;

  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    private readonly ordersService: OrdersService,
    config: ConfigService,
  ) {
    this.enabled = String(config.get('JOBS_ENABLED')) !== 'false';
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
}
