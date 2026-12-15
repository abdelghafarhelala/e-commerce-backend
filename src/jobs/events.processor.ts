import { Processor } from '@nestjs/bullmq';
import { InjectModel } from '@nestjs/mongoose';
import { Job, UnrecoverableError } from 'bullmq';
import { Model } from 'mongoose';
import { EmailsService } from '../emails/emails.service';
import type { EmailTemplate } from '../emails/templates';
import { PaymentMethod } from '../orders/order-state';
import { Order, OrderDocument } from '../orders/schemas/order.schema';
import { User, UserDocument } from '../users/schemas/user.schema';
import { JobProcessor } from './job-processor';
import { EVENTS_QUEUE } from './queues';

type Payload = Record<string, unknown>;

/**
 * Domain events from the outbox -> what should happen because of them.
 * One event can fan out to several effects (email now; push, analytics,
 * a webhook to a partner later), each idempotent on its own.
 *
 * Jobs carry ids (orderNumber), not documents: we re-read the order here,
 * so a job that runs minutes later never sends stale data.
 */
@Processor(EVENTS_QUEUE, { autorun: false, concurrency: 5 })
export class EventsProcessor extends JobProcessor {
  private readonly handlers: Record<string, (p: Payload) => Promise<void>> = {
    'order.placed': (p) => this.orderEmail(p, 'order-confirmed', true),
    'order.paid': (p) => this.orderEmail(p, 'order-paid'),
    'order.refunded': (p) => this.orderEmail(p, 'order-refunded'),
    'order.late_payment_refunded': (p) =>
      this.orderEmail(p, 'late-payment-refunded'),
  };

  constructor(
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    private readonly emails: EmailsService,
  ) {
    super();
  }

  async process(job: Job<Payload>): Promise<void> {
    const handler = this.handlers[job.name];
    if (!handler) {
      // Retrying won't make a handler appear: fail now, keep it for a human.
      throw new UnrecoverableError(`no handler for event "${job.name}"`);
    }
    await handler(job.data);
  }

  private async orderEmail(
    payload: Payload,
    template: Extract<
      EmailTemplate,
      | 'order-confirmed'
      | 'order-paid'
      | 'order-refunded'
      | 'late-payment-refunded'
    >,
    codOnly = false,
  ) {
    const orderNumber = String(payload.orderNumber);
    const order = await this.orderModel.findOne({ orderNumber }).lean().exec();
    if (!order) {
      throw new UnrecoverableError(`order ${orderNumber} not found`);
    }
    // Card orders are "confirmed" by their payment (order.paid), not here.
    if (codOnly && order.paymentMethod !== PaymentMethod.CashOnDelivery) {
      return;
    }
    const user = await this.userModel.findById(order.user).lean().exec();
    if (!user) {
      throw new UnrecoverableError(`customer of ${orderNumber} not found`);
    }
    await this.emails.enqueue({
      key: `${template}:${orderNumber}`,
      to: user.email,
      template,
      params: { name: user.name, orderNumber, total: order.total },
    });
  }
}
