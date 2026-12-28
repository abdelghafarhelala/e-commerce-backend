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
import { AdminAlertsService } from '../emails/admin-alerts.service';
import { EmailsService } from '../emails/emails.service';
import { renderEmail, type EmailTemplate } from '../emails/templates';
import {
  EMAIL_VERIFICATION_REQUESTED,
  EmailVerificationService,
} from '../auth/email-verification.service';
import { PasswordResetService } from '../auth/password-reset.service';
import { OrderStatus, PaymentMethod } from '../orders/order-state';
import { Order, OrderDocument } from '../orders/schemas/order.schema';
import { RefundVia, ReturnKind } from '../orders/returns/return-state';
import {
  ReturnRequest,
  ReturnRequestDocument,
} from '../orders/returns/return.schema';
import { ReturnShipping } from '../shop-settings/schemas/shop-settings.schema';
import { User, UserDocument } from '../users/schemas/user.schema';
import {
  STAFF_NOTIFIERS,
  type StaffNews,
  type StaffNotifier,
} from '../staff-news/staff-notifier';
import { JobProcessor } from './job-processor';
import { EVENTS_QUEUE } from './queues';

/** A Fawry number or a wallet: then no text about "your card" or her bank. */
const isCardPaid = ({ voucher, paidWith }: Order) =>
  !voucher && paidWith !== 'wallet';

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
    'order.placed': async (p) => {
      await this.orderEmail(p, 'order-confirmed', true);
      await this.newOrder(p, true);
    },
    'order.voucher_ready': (p) => this.voucherEmail(p),
    'order.paid': async (p) => {
      await this.orderEmail(p, 'order-paid');
      await this.newOrder(p, false);
    },
    'order.shipped': (p) => this.orderEmail(p, 'order-shipped'),
    'order.refund_needed': (p) => this.refundNeeded(p),
    'order.refunded': (p) => this.orderEmail(p, 'order-refunded'),
    'order.late_payment_refunded': (p) =>
      this.orderEmail(p, 'late-payment-refunded'),
    'return.requested': (p) => this.returnRequested(p),
    'return.approved': (p) => this.returnEmail(p, 'return-approved'),
    'return.rejected': (p) => this.returnEmail(p, 'return-rejected'),
    'return.refunded': (p) => this.returnEmail(p, 'return-refunded'),
    'stock.low': (p, job) => this.lowStock(p, job),
    'auth.password_reset_requested': (p) => this.passwordReset(p),
    'auth.password_changed': (p, job) => this.passwordChanged(p, job),
    [EMAIL_VERIFICATION_REQUESTED]: (p) => this.verificationEmail(p),
  };

  constructor(
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    @InjectModel(ReturnRequest.name)
    private readonly returns: Model<ReturnRequestDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    private readonly emails: EmailsService,
    private readonly adminAlerts: AdminAlertsService,
    private readonly passwordResets: PasswordResetService,
    private readonly emailVerification: EmailVerificationService,
    @Inject(EMAIL_SENDER) private readonly sender: EmailSender,
    @Inject(STAFF_NOTIFIERS) private readonly staff: StaffNotifier[],
    private readonly config: ConfigService,
  ) {
    super();
  }

  async handle(job: Job<Payload>): Promise<void> {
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
      | 'order-shipped'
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
    const user = await this.customerOf(order);
    if (!user) return;
    await this.emails.enqueue({
      key: `${template}:${orderNumber}`,
      to: user.email,
      template,
      params: {
        name: user.name,
        orderNumber,
        total: order.total,
        isCash: order.paymentMethod === PaymentMethod.CashOnDelivery,
        isCard: isCardPaid(order),
      },
    });
  }

  /**
   * A new order to pack: a cash one as soon as it is placed, any other when
   * its money is here (most unpaid ones are never paid).
   */
  private async newOrder(payload: Payload, isCash: boolean) {
    const orderNumber = String(payload.orderNumber);
    const order = await this.orderModel.findOne({ orderNumber }).lean().exec();
    if (!order) {
      throw new UnrecoverableError(`order ${orderNumber} not found`);
    }
    if ((order.paymentMethod === PaymentMethod.CashOnDelivery) !== isCash) {
      return;
    }
    const dashboard = this.config.get<string>('DASHBOARD_URL');
    await this.tellStaff({
      template: 'new-order',
      id: orderNumber,
      params: {
        orderNumber,
        total: order.total,
        isCash,
        governorate: order.shippingAddress.governorate,
        items: order.items.map(({ name, quantity }) => ({ name, quantity })),
        link: dashboard
          ? `${dashboard.replace(/\/+$/, '')}/orders/${encodeURIComponent(orderNumber)}`
          : null,
      },
    });
  }

  /**
   * All of them get their turn, also when one fails; then the job is tried
   * again.
   */
  private async tellStaff(news: StaffNews) {
    const results = await Promise.allSettled(
      this.staff.map((notifier) => notifier.tell(news)),
    );
    const failed = results.find(({ status }) => status === 'rejected');
    if (failed) throw (failed as PromiseRejectedResult).reason;
  }

  /** The number to pay with at a kiosk: she may have closed that page. */
  private async voucherEmail(payload: Payload) {
    const orderNumber = String(payload.orderNumber);
    const order = await this.orderModel.findOne({ orderNumber }).lean().exec();
    if (!order) {
      throw new UnrecoverableError(`order ${orderNumber} not found`);
    }
    const { voucher, status, total } = order;
    // Paid or cancelled in the meantime: the number would only confuse her.
    if (!voucher || status !== OrderStatus.AwaitingPayment) return;
    const user = await this.customerOf(order);
    if (!user) return;
    await this.emails.enqueue({
      key: `order-voucher:${orderNumber}:${voucher.reference}`,
      to: user.email,
      template: 'order-voucher',
      params: {
        name: user.name,
        orderNumber,
        total,
        reference: voucher.reference,
        payBy: voucher.payBy.toISOString(),
      },
    });
  }

  /** null: a guest who gave no email. We call her. */
  private async customerOf(
    order: Order,
  ): Promise<{ email: string; name: string } | null> {
    const user = order.user
      ? await this.userModel.findById(order.user).lean().exec()
      : { email: order.guestEmail, name: order.shippingAddress.fullName };
    if (!user) {
      throw new UnrecoverableError(
        `customer of ${order.orderNumber} not found`,
      );
    }
    const { email, name } = user;
    return email ? { email, name } : null;
  }

  private async findReturn(payload: Payload) {
    const returnNumber = String(payload.returnNumber);
    const one = await this.returns.findOne({ returnNumber }).lean().exec();
    if (!one) {
      throw new UnrecoverableError(`return ${returnNumber} not found`);
    }
    return one;
  }

  /** Our answer to her request, or her money. */
  private async returnEmail(
    payload: Payload,
    template: 'return-approved' | 'return-rejected' | 'return-refunded',
  ) {
    const one = await this.findReturn(payload);
    const { returnNumber, orderNumber, item, refund } = one;
    const order = await this.orderModel.findOne({ orderNumber }).lean().exec();
    const user = order && (await this.customerOf(order));
    if (!user) return;
    await this.emails.enqueue({
      key: `${template}:${returnNumber}`,
      to: user.email,
      template,
      params: {
        name: user.name,
        orderNumber,
        item: item.nameAr ?? item.name,
        isExchange: one.kind === ReturnKind.Exchange,
        weShip: one.shippingPaidBy === ReturnShipping.Shop,
        answer: one.answer ?? '',
        amount: refund.amount,
        isCard: refund.via === RefundVia.Card && isCardPaid(order),
      },
    });
  }

  private async returnRequested(payload: Payload) {
    const { returnNumber, orderNumber, item, kind } =
      await this.findReturn(payload);
    await this.tellStaff({
      template: 'return-requested',
      id: returnNumber,
      params: {
        returnNumber,
        orderNumber,
        item: item.name,
        isExchange: kind === ReturnKind.Exchange,
      },
    });
  }

  /** She cancelled an order that was paid: somebody must send it back. */
  private async refundNeeded(payload: Payload) {
    const orderNumber = String(payload.orderNumber);
    await this.tellStaff({
      template: 'refund-needed',
      id: orderNumber,
      params: { orderNumber, total: Number(payload.total) },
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
    for (const to of await this.adminAlerts.recipients()) {
      await this.emails.enqueue({
        key: `low-stock:${job.id}:${to}`,
        to,
        template: 'low-stock',
        params,
      });
    }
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
    await this.sendNow(
      link.to,
      renderEmail('password-reset', {
        name: link.name,
        resetUrl: link.resetUrl,
      }),
    );
  }

  /** Same reasons as the reset link: the token never goes into a queue job. */
  private async verificationEmail(payload: Payload) {
    const link = await this.emailVerification.issue(String(payload.userId));
    if (!link) {
      return; // user gone, or already verified
    }
    await this.sendNow(
      link.to,
      renderEmail('verify-email', {
        name: link.name,
        verifyUrl: link.verifyUrl,
      }),
    );
  }

  private async sendNow(to: string, message: ReturnType<typeof renderEmail>) {
    try {
      await this.sender.send({ to, ...message });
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
