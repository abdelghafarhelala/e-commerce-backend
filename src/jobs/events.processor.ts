import { Processor } from '@nestjs/bullmq';
import { Inject } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Job, UnrecoverableError } from 'bullmq';
import { Model } from 'mongoose';
import {
  EMAIL_SENDER,
  PermanentEmailError,
  type EmailSender,
} from '../emails/email-sender';
import { EmailsService } from '../emails/emails.service';
import { renderEmail, type EmailTemplate } from '../emails/templates';
import { PasswordResetService } from '../auth/password-reset.service';
import { PaymentMethod } from '../orders/order-state';
import { Order, OrderDocument } from '../orders/schemas/order.schema';
import { Role } from '../users/enums/role.enum';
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
  private readonly handlers: Record<
    string,
    (p: Payload, job: Job<Payload>) => Promise<void>
  > = {
    'order.placed': (p) => this.orderEmail(p, 'order-confirmed', true),
    'order.paid': (p) => this.orderEmail(p, 'order-paid'),
    'order.refunded': (p) => this.orderEmail(p, 'order-refunded'),
    'order.late_payment_refunded': (p) =>
      this.orderEmail(p, 'late-payment-refunded'),
    'stock.low': (p, job) => this.lowStock(p, job),
    'auth.password_reset_requested': (p) => this.passwordReset(p),
    'auth.password_changed': (p, job) => this.passwordChanged(p, job),
  };

  constructor(
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    private readonly emails: EmailsService,
    private readonly config: ConfigService,
    private readonly passwordResets: PasswordResetService,
    @Inject(EMAIL_SENDER) private readonly sender: EmailSender,
  ) {
    super();
  }

  async process(job: Job<Payload>): Promise<void> {
    const handler = this.handlers[job.name];
    if (!handler) {
      // Retrying won't make a handler appear: fail now, keep it for a human.
      throw new UnrecoverableError(`no handler for event "${job.name}"`);
    }
    await handler(job.data, job);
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

  /** One email per admin; the key includes the job id (one per crossing). */
  private async lowStock(payload: Payload, job: Job<Payload>) {
    const params = {
      name: String(payload.name),
      sku: String(payload.sku),
      stock: Number(payload.stock),
      threshold: Number(payload.threshold),
    };
    for (const to of await this.adminRecipients()) {
      await this.emails.enqueue({
        key: `low-stock:${job.id}:${to}`,
        to,
        template: 'low-stock',
        params,
      });
    }
  }

  /** ADMIN_ALERT_EMAILS, or every admin user when it's empty. */
  private async adminRecipients(): Promise<string[]> {
    const configured = String(this.config.get('ADMIN_ALERT_EMAILS') ?? '')
      .split(',')
      .map((e) => e.trim())
      .filter(Boolean);
    if (configured.length) {
      return configured;
    }
    const admins = await this.userModel
      .find({ role: Role.Admin }, { email: 1 })
      .lean()
      .exec();
    return admins.map((a) => a.email);
  }

  /**
   * Sent HERE, not through the emails queue: the email job would carry the
   * token, and queue jobs are kept in Redis for days. If sending fails, the
   * retry creates a new link (which cancels the old one).
   */
  private async passwordReset(payload: Payload) {
    const link = await this.passwordResets.issue(String(payload.email));
    if (!link) {
      return; // unknown email: nothing to send (the API answered the same)
    }
    const message = renderEmail('password-reset', {
      name: link.name,
      resetUrl: link.resetUrl,
    });
    try {
      await this.sender.send({ to: link.to, ...message });
    } catch (error) {
      if (error instanceof PermanentEmailError) {
        throw new UnrecoverableError(error.message);
      }
      throw error;
    }
  }

  private async passwordChanged(payload: Payload, job: Job<Payload>) {
    const user = await this.userModel
      .findById(String(payload.userId))
      .lean()
      .exec();
    if (!user) {
      return;
    }
    await this.emails.enqueue({
      key: `password-changed:${job.id}`,
      to: user.email,
      template: 'password-changed',
      params: { name: user.name },
    });
  }
}
