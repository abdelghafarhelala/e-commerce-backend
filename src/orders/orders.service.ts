import { emailStart } from '../common/text/search-filter';
import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { AuditService } from '../audit/audit.service';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { ApiException } from '../common/errors/api-exception';
import { PaymentAttemptsService } from '../payments/payment-attempts.service';
import { PaymentProviderError } from '../payments/payment-provider';
import { PaymentDocument } from '../payments/schemas/payment.schema';
import { OutboxService } from '../outbox/outbox.service';
import { InventoryMovementType } from '../products/enums/inventory-movement-type.enum';
import {
  InventoryMovement,
  InventoryMovementDocument,
} from '../products/schemas/inventory-movement.schema';
import {
  ProductVariant,
  ProductVariantDocument,
} from '../products/schemas/product-variant.schema';
import { Role } from '../users/enums/role.enum';
import {
  DELETED_USER_NAME,
  User,
  UserDocument,
} from '../users/schemas/user.schema';
import {
  NO_ORDERS,
  ORDER_SORT,
  orderSearch,
  OrderSort,
  OrderStatusCounts,
  OrderTotals,
  orderTotalsPipeline,
  toStatusCounts,
} from './admin-order-list';
import {
  AdminOrderQueryDto,
  CustomerKind,
  MyOrdersQueryDto,
  OrderGroup,
  OrderListQueryDto,
} from './dto/order-query.dto';
import {
  canTransition,
  CUSTOMER_CANCELLABLE,
  OrderPaymentStatus,
  OrderStatus,
  PAST_STATUSES,
  PAYMENT_ONLY_TRANSITIONS,
  PaymentMethod,
  TRANSITIONS,
} from './order-state';
import { Order, OrderDocument } from './schemas/order.schema';
import { ProductSummaryService } from '../products/product-summary.service';
import { CouponsService } from '../coupons/coupons.service';

type Paginated<T> = { data: T[]; page: number; totalPages: number };

/** Who changed an order: a user, an admin, or the system (jobs, webhooks). */
export interface Actor {
  userId: string | null;
  role: Role | 'system';
}
export const SYSTEM_ACTOR: Actor = { userId: null, role: 'system' };

/**
 * Reading orders + every status change. Rules:
 * - Customers only ever see their own orders: the owner is IN the query, and
 *   another user's order is a 404 (not 403: we don't confirm it exists).
 * - Status changes only through transition()/cancel(), which follow the
 *   TRANSITIONS table and update atomically with the expected current
 *   status in the filter (two admins at once: only one wins).
 */
@Injectable()
export class OrdersService {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    @InjectModel(ProductVariant.name)
    private readonly variantModel: Model<ProductVariantDocument>,
    @InjectModel(InventoryMovement.name)
    private readonly movementModel: Model<InventoryMovementDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    private readonly paymentAttempts: PaymentAttemptsService,
    private readonly summaries: ProductSummaryService,
    private readonly audit: AuditService,
    private readonly coupons: CouponsService,
    private readonly outbox: OutboxService,
  ) {}

  // ===================================================================== read

  listMine(
    userId: string,
    query: MyOrdersQueryDto,
  ): Promise<Paginated<OrderDocument>> {
    const past = {
      [query.group === OrderGroup.Past ? '$in' : '$nin']: PAST_STATUSES,
    };
    return this.paginate(
      {
        user: new Types.ObjectId(userId),
        ...(query.group ? { status: past } : {}),
      },
      query,
    );
  }

  findMine(userId: string, orderNumber: string): Promise<OrderDocument> {
    return this.findOrThrow(this.scope(orderNumber, userId));
  }

  /** A guest's order, by the secret key of her link. */
  async findByToken(token: string | undefined): Promise<OrderDocument> {
    // Without this, "no key" would find the orders that have none.
    if (!token) {
      throw new NotFoundException('Order not found');
    }
    return this.findOrThrow({ accessToken: token });
  }

  async adminList(
    query: AdminOrderQueryDto,
  ): Promise<Paginated<OrderDocument>> {
    const filter = await this.adminFilter(query);
    return filter
      ? this.paginate(filter, query, query.sort)
      : { data: [], page: query.page ?? 1, totalPages: 1 };
  }

  /**
   * The numbers on the status tabs. They follow every filter except the
   * status: each one says how many orders its tab would show.
   */
  async adminStatusCounts(
    query: AdminOrderQueryDto,
  ): Promise<OrderStatusCounts> {
    const filter = await this.adminFilter({ ...query, status: undefined });
    if (!filter) {
      return toStatusCounts([]);
    }
    return toStatusCounts(
      await this.orderModel
        .aggregate<{ _id: OrderStatus; count: number }>([
          { $match: filter },
          { $group: { _id: '$status', count: { $sum: 1 } } },
        ])
        .exec(),
    );
  }

  /** The dashboard's filters as a query. null: nothing can match. */
  private async adminFilter(
    query: AdminOrderQueryDto,
  ): Promise<Record<string, unknown> | null> {
    const filter: Record<string, unknown> = {};
    if (query.customer) {
      filter.user =
        query.customer === CustomerKind.Guest ? null : { $ne: null };
    }
    if (query.status) {
      filter.status = query.status;
    }
    if (query.paymentStatus) {
      filter.paymentStatus = query.paymentStatus;
    }
    if (query.paymentMethod) {
      filter.paymentMethod = query.paymentMethod;
    }
    if (query.governorate) {
      filter['shippingAddress.governorate'] = query.governorate;
    }
    if (query.minTotal !== undefined || query.maxTotal !== undefined) {
      filter.total = {
        ...(query.minTotal !== undefined ? { $gte: query.minTotal } : {}),
        ...(query.maxTotal !== undefined ? { $lte: query.maxTotal } : {}),
      };
    }
    if (query.orderNumber) {
      filter.orderNumber = query.orderNumber;
    }
    if (query.from || query.to) {
      filter.createdAt = {
        ...(query.from ? { $gte: new Date(query.from) } : {}),
        ...(query.to ? { $lt: new Date(query.to) } : {}),
      };
    }
    if (query.email) {
      const user = await this.userModel
        .findOne({ email: query.email.toLowerCase() }, { _id: 1 })
        .lean()
        .exec();
      filter.$and = [
        {
          $or: [
            { guestEmail: query.email.toLowerCase() },
            ...(user ? [{ user: user._id }] : []),
          ],
        },
      ];
    }
    if (query.search) {
      const users = await this.userModel
        .find(emailStart(query.search), { _id: 1 })
        .lean()
        .exec();
      filter.$or = [
        ...orderSearch(query.search),
        { user: { $in: users.map((user) => user._id) } },
        { guestEmail: emailStart(query.search).email },
      ];
    }
    return filter;
  }

  /** About every order: the list's filters don't change them. */
  async adminTotals(): Promise<OrderTotals> {
    const [totals] = await this.orderModel
      .aggregate<OrderTotals>(orderTotalsPipeline())
      .exec();
    return totals ?? NO_ORDERS;
  }

  /**
   * The admin's order view, with who ordered it. A deleted (or, in old
   * data, removed) user shows as "Deleted user": the order and its totals
   * are a snapshot and never change (Phase 9, Step 4).
   */
  async adminFind(orderNumber: string): Promise<Record<string, unknown>> {
    const order = await this.findOrThrow(this.scope(orderNumber));
    if (!order.user) {
      return {
        ...(order.toJSON() as unknown as Record<string, unknown>),
        customer: {
          id: null,
          name: order.shippingAddress.fullName,
          email: order.guestEmail,
          deleted: false,
          guest: true,
        },
      };
    }
    const user = await this.userModel
      .findById(order.user, { name: 1, email: 1, deletedAt: 1 })
      .lean()
      .exec();
    const customer =
      user && !user.deletedAt
        ? {
            id: String(order.user),
            name: user.name,
            email: user.email,
            deleted: false,
            guest: false,
          }
        : {
            id: String(order.user),
            name: DELETED_USER_NAME,
            email: null,
            deleted: true,
            guest: false,
          };
    return {
      ...(order.toJSON() as unknown as Record<string, unknown>),
      customer,
    };
  }

  // ==================================================================== write

  /** Admin status change. "cancelled" goes through cancel() (returns stock). */
  async changeStatus(
    orderNumber: string,
    to: OrderStatus,
    actor: AuthenticatedUser,
    reason?: string,
  ): Promise<OrderDocument> {
    if (to === OrderStatus.Cancelled) {
      return this.cancel(orderNumber, actor, reason);
    }
    const order = await this.findOrThrow(this.scope(orderNumber));
    this.assertTransition(order.status, to);
    if (
      PAYMENT_ONLY_TRANSITIONS.some(([f, t]) => f === order.status && t === to)
    ) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        'INVALID_STATUS_TRANSITION',
        'Only a confirmed payment can move this order forward',
        { from: order.status, to },
      );
    }

    // The change and its audit line: both or neither.
    return this.connection.transaction(async (session) => {
      const updated = await this.orderModel
        .findOneAndUpdate(
          { _id: order._id, status: order.status }, // <- expected current status
          {
            $set: { status: to },
            $push: {
              statusHistory: this.historyEntry(order.status, to, actor, reason),
            },
          },
          { returnDocument: 'after', session },
        )
        .exec();
      if (!updated) {
        throw await this.concurrentChange(order._id);
      }
      await this.recordStatusChange(order, to, reason, session);
      if (to === OrderStatus.Shipped) {
        await this.outbox.add(
          'order.shipped',
          { orderNumber: order.orderNumber },
          session,
          `order.shipped:${order.orderNumber}`,
        );
      }
      return updated;
    });
  }

  /** An ADMIN's status change (shoppers' own cancels are normal traffic). */
  private recordStatusChange(
    order: OrderDocument,
    to: OrderStatus,
    reason: string | undefined,
    session: ClientSession,
  ): Promise<void> {
    return this.audit.record(
      {
        action: 'order.status',
        target: { kind: 'order', id: order.orderNumber },
        changes: { status: { from: order.status, to }, reason },
      },
      session,
    );
  }

  /**
   * Cancel = status change + stock back + ledger entries, in ONE transaction.
   * Customers: own orders, only while pending/confirmed.
   * Admins: any order the TRANSITIONS table allows to be cancelled.
   * Safe against double cancel: the update's filter expects the old status,
   * so only one request can win, and stock is returned exactly once.
   */
  async cancel(
    orderNumber: string,
    actor: AuthenticatedUser,
    reason?: string,
  ): Promise<OrderDocument> {
    const isAdmin = actor.role === Role.Admin;
    return this.cancelFound(
      this.scope(orderNumber, isAdmin ? undefined : actor.userId),
      actor,
      reason,
    );
  }

  /** The same for a guest, with the key of her link. */
  async cancelByToken(
    token: string | undefined,
    reason?: string,
  ): Promise<OrderDocument> {
    const { orderNumber } = await this.findByToken(token);
    return this.cancelFound(
      { orderNumber, accessToken: token },
      { userId: null, role: Role.User },
      reason,
    );
  }

  private cancelFound(
    filter: Record<string, unknown>,
    actor: Actor,
    reason?: string,
  ): Promise<OrderDocument> {
    const isAdmin = actor.role === Role.Admin;
    return this.connection.transaction(async (session) => {
      const order = await this.findOrThrow(filter, session);
      const allowed =
        canTransition(order.status, OrderStatus.Cancelled) &&
        (isAdmin || CUSTOMER_CANCELLABLE.includes(order.status));
      if (!allowed) {
        throw new ApiException(
          HttpStatus.CONFLICT,
          'ORDER_NOT_CANCELLABLE',
          `An order that is ${order.status} cannot be cancelled`,
          { status: order.status },
        );
      }
      const cancelled = await this.cancelInTransaction(
        order,
        actor,
        reason,
        session,
      );
      if (isAdmin) {
        await this.recordStatusChange(
          order,
          OrderStatus.Cancelled,
          reason,
          session,
        );
      } else if (order.paymentStatus === OrderPaymentStatus.Paid) {
        // Money goes back only by a person's click: tell them.
        await this.outbox.add(
          'order.refund_needed',
          { orderNumber: order.orderNumber, total: order.total },
          session,
          `order.refund_needed:${order.orderNumber}`,
        );
      }
      return cancelled;
    });
  }

  /**
   * THE one "cancel and give the stock back" routine: customer and admin
   * cancels, the payment-deadline job, refunds. Must run in the caller's
   * transaction. Throws ORDER_STATUS_CHANGED if someone else changed the
   * order since it was read (only one of two racing requests wins).
   */
  async cancelInTransaction(
    order: OrderDocument,
    actor: Actor,
    reason: string | undefined,
    session: ClientSession,
  ): Promise<OrderDocument> {
    const updated = await this.orderModel
      .findOneAndUpdate(
        { _id: order._id, status: order.status }, // <- expected current status
        {
          $set: { status: OrderStatus.Cancelled, paymentDeadline: null },
          $push: {
            statusHistory: this.historyEntry(
              order.status,
              OrderStatus.Cancelled,
              actor,
              reason,
            ),
          },
        },
        { returnDocument: 'after', session },
      )
      .exec();
    if (!updated) {
      throw await this.concurrentChange(order._id);
    }

    // Unpaid card order: the stock was only RESERVED -> "release".
    // Anything else: it was sold -> "return".
    const wasReserved = order.status === OrderStatus.AwaitingPayment;
    const lines = [...order.items].sort((a, b) =>
      a.variant.toString().localeCompare(b.variant.toString()),
    );
    const movements: Partial<InventoryMovement>[] = [];
    for (const line of lines) {
      const variant = await this.variantModel
        .findOneAndUpdate(
          { _id: line.variant },
          { $inc: { stock: line.quantity } },
          { returnDocument: 'after', session },
        )
        .lean()
        .exec();
      if (!variant) {
        continue; // variant deleted since: nothing to restock
      }
      // Back from 0: the product is in stock again.
      await this.summaries.afterStockChange(
        variant.product,
        variant.stock - line.quantity,
        variant.stock,
        session,
      );
      movements.push({
        variant: line.variant,
        type: wasReserved
          ? InventoryMovementType.Release
          : InventoryMovementType.Return,
        quantity: line.quantity,
        balanceAfter: variant.stock,
        reason: wasReserved ? 'not paid' : 'order cancelled',
        refType: 'order',
        refId: order.orderNumber,
        createdBy: actor.userId ? new Types.ObjectId(actor.userId) : undefined,
      });
    }
    if (movements.length) {
      await this.movementModel.insertMany(movements, { session });
    }
    // The coupon use comes back (Phase 9): usedCount - 1, its row removed.
    await this.coupons.releaseInTransaction(order, session);
    // No more money for this order: close attempts still open.
    await this.paymentAttempts.expireOpen(order._id, session);
    return updated;
  }

  /**
   * A new payment attempt for an unpaid card order ("Try again").
   * Idempotent per Idempotency-Key, like checkout.
   */
  async pay(
    orderNumber: string,
    user: AuthenticatedUser,
    key: string,
  ): Promise<{ payment: PaymentDocument; created: boolean }> {
    return this.startPayment(
      await this.findOrThrow(this.scope(orderNumber, user.userId)),
      user.email,
      key,
    );
  }

  /** The same for a guest, with the key of her link. */
  async payByToken(token: string | undefined, key: string) {
    const order = await this.findByToken(token);
    return this.startPayment(order, order.guestEmail ?? '', key);
  }

  private async startPayment(
    order: OrderDocument,
    email: string,
    key: string,
  ): Promise<{ payment: PaymentDocument; created: boolean }> {
    const payable =
      order.paymentMethod === PaymentMethod.Card &&
      order.status === OrderStatus.AwaitingPayment &&
      !!order.paymentDeadline &&
      order.paymentDeadline.getTime() > Date.now();
    if (!payable) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        'ORDER_NOT_PAYABLE',
        'This order is not waiting for a payment',
        { status: order.status, paymentStatus: order.paymentStatus },
      );
    }
    try {
      return await this.paymentAttempts.start(
        order,
        {
          name: order.shippingAddress.fullName,
          email,
          phone: order.shippingAddress.phone,
        },
        key,
      );
    } catch (error) {
      if (error instanceof PaymentProviderError) {
        throw new ApiException(
          HttpStatus.BAD_GATEWAY,
          'PAYMENT_PROVIDER_UNAVAILABLE',
          'The payment service is not available. Please try again.',
        );
      }
      throw error;
    }
  }

  // ================================================================ internals

  /** The owner is part of the query for customers (IDOR protection). */
  private scope(orderNumber: string, userId?: string) {
    return {
      orderNumber: orderNumber.trim().toUpperCase(),
      ...(userId ? { user: new Types.ObjectId(userId) } : {}),
    };
  }

  private async findOrThrow(
    filter: Record<string, unknown>,
    session?: ClientSession,
  ): Promise<OrderDocument> {
    const order = await this.orderModel
      .findOne(filter)
      .session(session ?? null)
      .exec();
    if (!order) {
      throw new NotFoundException('Order not found');
    }
    return order;
  }

  private assertTransition(from: OrderStatus, to: OrderStatus): void {
    if (!canTransition(from, to)) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        'INVALID_STATUS_TRANSITION',
        `Cannot change an order from ${from} to ${to}`,
        { from, to, allowed: TRANSITIONS[from] },
      );
    }
  }

  /** Someone changed the status between our read and our update. */
  private async concurrentChange(orderId: Types.ObjectId) {
    const current = await this.orderModel
      .findById(orderId, { status: 1 })
      .lean()
      .exec();
    return new ApiException(
      HttpStatus.CONFLICT,
      'ORDER_STATUS_CHANGED',
      'The order was changed by someone else. Please reload it.',
      { status: current?.status },
    );
  }

  historyEntry(
    from: OrderStatus,
    to: OrderStatus,
    actor: Actor,
    reason?: string,
  ) {
    return {
      from,
      to,
      at: new Date(),
      by: actor.userId ? new Types.ObjectId(actor.userId) : null,
      byRole: actor.role,
      reason: reason ?? null,
    };
  }

  private async paginate(
    filter: Record<string, unknown>,
    query: OrderListQueryDto,
    sort = OrderSort.Newest,
  ): Promise<Paginated<OrderDocument>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 10;
    const [data, total] = await Promise.all([
      this.orderModel
        .find(filter)
        .sort(ORDER_SORT[sort])
        .skip((page - 1) * limit)
        .limit(limit)
        .exec(),
      this.orderModel.countDocuments(filter).exec(),
    ]);
    return { data, page, totalPages: Math.ceil(total / limit) || 1 };
  }
}
