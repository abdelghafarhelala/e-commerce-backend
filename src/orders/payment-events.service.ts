import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';
import { ClientSession, Connection, Model } from 'mongoose';
import { CouponsService } from '../coupons/coupons.service';
import { OutboxService } from '../outbox/outbox.service';
import { PaymentAttemptsService } from '../payments/payment-attempts.service';
import type {
  PaymentEvent,
  ProviderName,
  Voucher,
} from '../payments/payment-provider';
import {
  PaymentStatus,
  paymentStatusesBefore,
} from '../payments/payment-state';
import { Payment, PaymentDocument } from '../payments/schemas/payment.schema';
import { InventoryMovementType } from '../products/enums/inventory-movement-type.enum';
import {
  InventoryMovement,
  InventoryMovementDocument,
} from '../products/schemas/inventory-movement.schema';
import {
  ProductVariant,
  ProductVariantDocument,
} from '../products/schemas/product-variant.schema';
import { OrderRefundsService } from './order-refunds.service';
import {
  WebhookEvent,
  WebhookEventDocument,
  WebhookEventResult,
} from '../payments/schemas/webhook-event.schema';
import {
  DEADLINE_REASON,
  OrderPaymentStatus,
  OrderStatus,
} from './order-state';
import { ReturnRefundsService } from './returns/return-refunds.service';
import { OrdersService, SYSTEM_ACTOR } from './orders.service';
import { Order, OrderDocument } from './schemas/order.schema';
import { ProductSummaryService } from '../products/product-summary.service';

const HOUR = 60 * 60_000;
/** Her money needs a moment to be reported, also in the last minute. */
const VOUCHER_GRACE_MS = 5 * 60_000;
/** The provider sends a message when she paid: we rarely need to ask. */
export const ASK_ABOUT_VOUCHER_EVERY_MS = HOUR;

export interface EventOutcome {
  result: WebhookEventResult | 'duplicate';
  note: string | null;
}

interface Decision extends EventOutcome {
  /** Runs AFTER the commit (HTTP calls, e.g. a refund). */
  after?: () => Promise<void>;
}

const processed = (note: string | null = null): Decision => ({
  result: WebhookEventResult.Processed,
  note,
});
const ignored = (note: string): Decision => ({
  result: WebhookEventResult.Ignored,
  note,
});
const flagged = (note: string): Decision => ({
  result: WebhookEventResult.Flagged,
  note,
});

/** E11000 on the webhook_events {provider, eventId} index = already received. */
const isDuplicateEvent = (error: unknown) => {
  const e = error as { code?: number; keyPattern?: Record<string, unknown> };
  return e?.code === 11000 && !!e.keyPattern && 'eventId' in e.keyPattern;
};

/**
 * What a provider event MEANS for our payments and orders.
 * Webhooks and reconciliation both come through here: ONE place decides
 * what "paid" means.
 *
 * Everything happens in one transaction, starting with inserting the event:
 * - a duplicate (same eventId) fails on the unique index -> "duplicate";
 * - if processing crashes, the event row is rolled back too, so the
 *   provider's retry is processed normally (not mistaken for a duplicate).
 */
@Injectable()
export class PaymentEventsService {
  private readonly voucherMs: number;

  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(WebhookEvent.name)
    private readonly eventModel: Model<WebhookEventDocument>,
    @InjectModel(Payment.name)
    private readonly paymentModel: Model<PaymentDocument>,
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    @InjectModel(ProductVariant.name)
    private readonly variantModel: Model<ProductVariantDocument>,
    @InjectModel(InventoryMovement.name)
    private readonly movementModel: Model<InventoryMovementDocument>,
    private readonly refunds: OrderRefundsService,
    private readonly returnRefunds: ReturnRefundsService,
    private readonly paymentAttempts: PaymentAttemptsService,
    private readonly ordersService: OrdersService,
    private readonly outbox: OutboxService,
    private readonly coupons: CouponsService,
    private readonly summaries: ProductSummaryService,
    config: ConfigService,
  ) {
    this.voucherMs = Number(config.getOrThrow('PAYMENT_VOUCHER_HOURS')) * HOUR;
  }

  /** A request with a bad signature: keep it (attack detection), do nothing. */
  async recordRejected(provider: string, payload: unknown, note: string) {
    await this.eventModel.create({
      provider,
      eventId: `rejected:${randomUUID()}`,
      payload,
      signatureValid: false,
      processedAt: new Date(),
      result: WebhookEventResult.Rejected,
      note,
    });
  }

  async handle(
    provider: string,
    event: PaymentEvent,
    payload: unknown,
  ): Promise<EventOutcome> {
    let decision: Decision;
    try {
      decision = await this.connection.transaction(async (session) => {
        const [stored] = await this.eventModel.create(
          [{ provider, eventId: event.eventId, payload }],
          { session },
        );
        const d = await this.apply(provider, event, session);
        await this.eventModel.updateOne(
          { _id: stored._id },
          { $set: { processedAt: new Date(), result: d.result, note: d.note } },
          { session },
        );
        return d;
      });
    } catch (error) {
      if (isDuplicateEvent(error)) {
        return { result: 'duplicate', note: null };
      }
      throw error;
    }
    if (decision.after) {
      await decision.after();
    }
    return { result: decision.result, note: decision.note };
  }

  // ---------------------------------------------------------------------------

  private async apply(
    provider: string,
    event: PaymentEvent,
    session: ClientSession,
  ): Promise<Decision> {
    const payment = await this.paymentModel
      .findOne(
        // Refund events of some providers (XPay) carry only the payment
        // intent: then the transaction id finds the attempt.
        event.providerRef
          ? {
              provider: provider as ProviderName,
              providerRef: event.providerRef,
            }
          : {
              provider: provider as ProviderName,
              providerTransactionId: event.providerTransactionId,
            },
      )
      .session(session)
      .exec();
    if (!payment) {
      return flagged(
        `unknown payment reference ${event.providerRef ?? event.providerTransactionId}`,
      );
    }
    // The money of a return is only a part of the payment.
    if (event.status === 'refunded' && event.currency === payment.currency) {
      const ofReturn = await this.returnRefunds.onRefunded(
        payment,
        event,
        session,
      );
      if (ofReturn) {
        return ofReturn.isNew
          ? processed(ofReturn.note)
          : ignored(ofReturn.note);
      }
    }
    // Never trust the amount just because the signature is valid: a session
    // created with a tampered amount is still "validly" paid.
    if (
      event.amount !== payment.amount ||
      event.currency !== payment.currency
    ) {
      return flagged(
        `amount/currency mismatch: got ${event.amount} ${event.currency}, ` +
          `expected ${payment.amount} ${payment.currency}`,
      );
    }

    const next = event.status as PaymentStatus;
    // Forward-only, with the allowed "from" statuses IN the filter.
    const moved = await this.paymentModel
      .findOneAndUpdate(
        { _id: payment._id, status: { $in: paymentStatusesBefore(next) } },
        {
          $set: {
            status: next,
            lastEventAt: event.occurredAt,
            ...(event.providerTransactionId
              ? { providerTransactionId: event.providerTransactionId }
              : {}),
            ...(event.voucher && {
              voucher: event.voucher,
              askAgainAt: new Date(Date.now() + ASK_ABOUT_VOUCHER_EVERY_MS),
            }),
          },
        },
        { returnDocument: 'after', session },
      )
      .exec();
    if (!moved) {
      return ignored(`stale: payment is already ${payment.status}`);
    }

    if (next === PaymentStatus.Succeeded) {
      return this.onSucceeded(moved, event, session);
    }
    if (next === PaymentStatus.Refunded) {
      return this.onRefunded(moved, session);
    }
    if (next === PaymentStatus.Pending && event.voucher) {
      return this.onVoucher(moved, event.voucher, session);
    }
    if (next === PaymentStatus.Failed && moved.voucher) {
      await this.dropVoucher(moved, session);
    }
    return processed();
  }

  /** She has a number to pay with: the order shows it, and waits for her. */
  private async onVoucher(
    payment: PaymentDocument,
    { reference, expiresAt }: Voucher,
    session: ClientSession,
  ): Promise<Decision> {
    const order = await this.orderModel
      .findOne({ _id: payment.order, status: OrderStatus.AwaitingPayment })
      .session(session)
      .exec();
    if (!order) {
      return flagged('a number to pay with, for an order that waits no more');
    }
    // Counted from the order, not from now: a new number on another try
    // must not hold the stock for another day.
    const latest = order.createdAt.getTime() + this.voucherMs;
    const payBy = new Date(Math.min(expiresAt?.getTime() ?? latest, latest));
    await this.orderModel.updateOne(
      { _id: order._id },
      {
        $set: { voucher: { reference, payBy } },
        // $max: never earlier than it was.
        $max: {
          paymentDeadline: new Date(payBy.getTime() + VOUCHER_GRACE_MS),
        },
      },
      { session },
    );
    const { orderNumber } = order;
    await this.outbox.add(
      'order.voucher_ready',
      { orderNumber },
      session,
      `order.voucher_ready:${orderNumber}:${reference}`,
    );
    return processed();
  }

  /** Its number works no more. A number of another try stays. */
  private async dropVoucher(
    { order, voucher }: PaymentDocument,
    session: ClientSession,
  ) {
    await this.orderModel.updateOne(
      { _id: order, 'voucher.reference': voucher?.reference },
      { $set: { voucher: null } },
      { session },
    );
  }

  private async onSucceeded(
    payment: PaymentDocument,
    event: PaymentEvent,
    session: ClientSession,
  ): Promise<Decision> {
    const order = await this.orderModel
      .findById(payment.order)
      .session(session)
      .exec();
    if (!order) {
      return flagged('payment for a missing order');
    }
    if (order.paymentStatus !== OrderPaymentStatus.Unpaid) {
      // Two attempts both succeeded: the customer paid twice.
      return flagged(
        `order already ${order.paymentStatus}: this payment needs a refund`,
      );
    }
    if (order.status === OrderStatus.AwaitingPayment) {
      const updated = await this.orderModel
        .findOneAndUpdate(
          { _id: order._id, status: OrderStatus.AwaitingPayment },
          {
            $set: {
              status: OrderStatus.Pending,
              paymentStatus: OrderPaymentStatus.Paid,
              paidAt: event.occurredAt,
              paidWith: event.method ?? null,
              paymentDeadline: null,
              // Paid in another way after all: no number any more.
              ...(!payment.voucher && { voucher: null }),
            },
            $push: {
              statusHistory: this.ordersService.historyEntry(
                OrderStatus.AwaitingPayment,
                OrderStatus.Pending,
                SYSTEM_ACTOR,
                'payment received',
              ),
            },
          },
          { returnDocument: 'after', session },
        )
        .exec();
      if (!updated) {
        // Changed under us: abort, the transaction is retried with fresh data.
        throw new Error('order changed while processing a payment');
      }
      await this.paymentAttempts.expireOpen(order._id, session);
      await this.outbox.add(
        'order.paid',
        { orderNumber: order.orderNumber },
        session,
        `order.paid:${order.orderNumber}`,
      );
      return processed();
    }
    if (order.status === OrderStatus.Cancelled) {
      return this.onLatePayment(order, event, session);
    }
    return flagged(`payment received for an order that is ${order.status}`);
  }

  /** The provider confirms the refund: only now is it "refunded". */
  private async onRefunded(
    payment: PaymentDocument,
    session: ClientSession,
  ): Promise<Decision> {
    const order = await this.orderModel
      .findOneAndUpdate(
        {
          _id: payment.order,
          paymentStatus: {
            $in: [OrderPaymentStatus.Paid, OrderPaymentStatus.RefundPending],
          },
        },
        { $set: { paymentStatus: OrderPaymentStatus.Refunded } },
        { returnDocument: 'after', session },
      )
      .exec();
    if (!order) {
      return flagged('refund for an order that was not paid');
    }
    await this.outbox.add(
      'order.refunded',
      { orderNumber: order.orderNumber },
      session,
      `order.refunded:${order.orderNumber}`,
    );
    return processed();
  }

  /**
   * Money arrived for a cancelled order. The written rule:
   * - released by the DEADLINE job and the stock is still there:
   *   re-reserve it and revive the order (the customer did pay);
   * - otherwise (stock gone, or the customer cancelled on purpose):
   *   full automatic refund, after the commit.
   */
  private async onLatePayment(
    order: OrderDocument,
    event: PaymentEvent,
    session: ClientSession,
  ): Promise<Decision> {
    const lastChange = order.statusHistory.at(-1);
    const releasedByDeadline =
      lastChange?.byRole === 'system' && lastChange.reason === DEADLINE_REASON;

    if (releasedByDeadline && (await this.reReserve(order, session))) {
      const revived = await this.orderModel
        .findOneAndUpdate(
          { _id: order._id, status: OrderStatus.Cancelled },
          {
            $set: {
              status: OrderStatus.Pending,
              paymentStatus: OrderPaymentStatus.Paid,
              paidAt: event.occurredAt,
              paidWith: event.method ?? null,
            },
            // A special transition, NOT in the TRANSITIONS table: only this
            // code path may bring a cancelled order back.
            $push: {
              statusHistory: this.ordersService.historyEntry(
                OrderStatus.Cancelled,
                OrderStatus.Pending,
                SYSTEM_ACTOR,
                'late payment: stock re-reserved',
              ),
            },
          },
          { returnDocument: 'after', session },
        )
        .exec();
      if (!revived) {
        throw new Error('order changed while processing a late payment');
      }
      // The cancel gave its coupon use back: it's used after all (Phase 9).
      await this.coupons.reapplyInTransaction(order, session);
      await this.outbox.add(
        'order.paid',
        { orderNumber: order.orderNumber },
        session,
        `order.paid:${order.orderNumber}`,
      );
      return processed('late payment: order revived');
    }

    const marked = await this.orderModel
      .findOneAndUpdate(
        {
          _id: order._id,
          status: OrderStatus.Cancelled,
          paymentStatus: OrderPaymentStatus.Unpaid,
        },
        {
          $set: {
            paymentStatus: OrderPaymentStatus.RefundPending,
            paidWith: event.method ?? null,
          },
        },
        { returnDocument: 'after', session },
      )
      .exec();
    if (!marked) {
      throw new Error('order changed while processing a late payment');
    }
    await this.outbox.add(
      'order.late_payment_refunded',
      { orderNumber: order.orderNumber },
      session,
      `order.late_payment_refunded:${order.orderNumber}`,
    );
    const orderNumber = order.orderNumber;
    return {
      ...processed('late payment: refund requested'),
      after: async () => {
        await this.refunds.tryProviderRefund(orderNumber);
      },
    };
  }

  /**
   * Takes the order's stock again, all lines or none. Mongo has no
   * savepoints, so on a missing line we put back what we took ourselves
   * (still inside the same transaction, so nobody saw it).
   */
  private async reReserve(
    order: OrderDocument,
    session: ClientSession,
  ): Promise<boolean> {
    const lines = [...order.items].sort((a, b) =>
      a.variant.toString().localeCompare(b.variant.toString()),
    );
    const taken: { line: (typeof lines)[number]; balance: number }[] = [];
    for (const line of lines) {
      const variant = await this.variantModel
        .findOneAndUpdate(
          {
            _id: line.variant,
            isActive: true,
            stock: { $gte: line.quantity },
          },
          { $inc: { stock: -line.quantity } },
          { returnDocument: 'after', session },
        )
        .lean()
        .exec();
      if (!variant) {
        for (const t of taken) {
          const back = await this.variantModel
            .findOneAndUpdate(
              { _id: t.line.variant },
              { $inc: { stock: t.line.quantity } },
              { returnDocument: 'after', session },
            )
            .lean()
            .exec();
          if (back) {
            await this.summaries.afterStockChange(
              back.product,
              back.stock - t.line.quantity,
              back.stock,
              session,
            );
          }
        }
        return false;
      }
      await this.summaries.afterStockChange(
        variant.product,
        variant.stock + line.quantity,
        variant.stock,
        session,
      );
      taken.push({ line, balance: variant.stock });
    }
    await this.movementModel.insertMany(
      taken.map((t) => ({
        variant: t.line.variant,
        type: InventoryMovementType.Reservation,
        quantity: -t.line.quantity,
        balanceAfter: t.balance,
        reason: 'late payment',
        refType: 'order',
        refId: order.orderNumber,
      })),
      { session },
    );
    return true;
  }
}
