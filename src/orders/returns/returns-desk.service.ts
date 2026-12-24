import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { AuditService } from '../../audit/audit.service';
import type { AuthenticatedUser } from '../../auth/strategies/jwt.strategy';
import { ApiException } from '../../common/errors/api-exception';
import {
  escapeRegex,
  phonePart,
  wordStart,
} from '../../common/text/search-filter';
import { searchWords } from '../../common/text/search-text';
import { OutboxService } from '../../outbox/outbox.service';
import { InventoryMovementType } from '../../products/enums/inventory-movement-type.enum';
import { OrderPaymentStatus, OrderStatus, PaymentMethod } from '../order-state';
import { Order, OrderDocument } from '../schemas/order.schema';
import { ReturnQueryDto, ReturnTab } from './dto';
import { PieceStockService } from './piece-stock.service';
import { pieces, refundWithDelivery } from './return-money';
import { ReturnRefundsService } from './return-refunds.service';
import {
  RefundStatus,
  RefundVia,
  ReturnKind,
  ReturnStatus,
} from './return-state';
import { ReturnRequest, ReturnRequestDocument } from './return.schema';
import { isRefunded, lockForReturns, returnChanged } from './returns.service';

type Filter = Record<string, unknown>;

const TABS: Record<ReturnTab, Filter> = {
  [ReturnTab.Asked]: { status: ReturnStatus.Requested },
  [ReturnTab.Coming]: { status: ReturnStatus.Approved },
  [ReturnTab.Money]: {
    status: ReturnStatus.Received,
    'refund.status': RefundStatus.Pending,
  },
  [ReturnTab.Done]: {
    status: ReturnStatus.Received,
    'refund.status': { $ne: RefundStatus.Pending },
  },
  [ReturnTab.Closed]: {
    status: { $in: [ReturnStatus.Rejected, ReturnStatus.Cancelled] },
  },
};

/** The shop's side: answer, receive, give the money back. */
@Injectable()
export class ReturnsDeskService {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(ReturnRequest.name)
    private readonly returns: Model<ReturnRequestDocument>,
    @InjectModel(Order.name) private readonly orders: Model<OrderDocument>,
    private readonly stock: PieceStockService,
    private readonly refunds: ReturnRefundsService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  // ===================================================================== read

  async list(query: ReturnQueryDto) {
    const { page = 1, limit = 10, tab } = query;
    const filter = { $and: [this.filter(query), tab ? TABS[tab] : {}] };
    const [data, total] = await Promise.all([
      this.returns
        .find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .exec(),
      this.returns.countDocuments(filter).exec(),
    ]);
    return { data, page, totalPages: Math.ceil(total / limit) || 1 };
  }

  /** The numbers on the tabs: every filter counts, except the tab. */
  async tabCounts(query: ReturnQueryDto) {
    const filter = this.filter(query);
    const count = (tab: Filter) =>
      this.returns.countDocuments({ $and: [filter, tab] }).exec();
    const tabs = Object.values(ReturnTab);
    const [total, ...counts] = await Promise.all([
      count({}),
      ...tabs.map((tab) => count(TABS[tab])),
    ]);
    return {
      total,
      byTab: Object.fromEntries(
        tabs.map((tab, i) => [tab, counts[i]]),
      ) as Record<ReturnTab, number>,
    };
  }

  private filter({ kind, orderNumber, search }: ReturnQueryDto): Filter {
    const all: Filter[] = [];
    if (kind) all.push({ kind });
    if (orderNumber) all.push({ orderNumber: orderNumber.toUpperCase() });
    if (search) {
      const digits = search.replace(/[\s+-]/g, '');
      // "12" is number ...-000012, like in the list of orders.
      const number = /^\d+$/.test(digits)
        ? { $regex: `-0*${digits}` }
        : { $regex: escapeRegex(search.toUpperCase()) };
      const phone = phonePart(search);
      const words = searchWords(search);
      all.push({
        $or: [
          { returnNumber: number },
          { orderNumber: number },
          ...(phone ? [{ customerPhone: { $regex: phone } }] : []),
          ...(words.length > 0
            ? [
                {
                  $and: words.map((word) => ({
                    customerName: wordStart(word),
                  })),
                },
              ]
            : []),
        ],
      });
    }
    return all.length > 0 ? { $and: all } : {};
  }

  async find(returnNumber: string): Promise<ReturnRequestDocument> {
    const found = await this.returns
      .findOne({ returnNumber: returnNumber.trim().toUpperCase() })
      .exec();
    if (!found) throw new NotFoundException('Request not found');
    return found;
  }

  // ==================================================================== write

  /** Yes. An exchange: the new piece is hers from now on. */
  async approve(returnNumber: string, admin: AuthenticatedUser) {
    const one = await this.find(returnNumber);
    return this.connection.transaction(async (session) => {
      const updated = await this.move(
        one,
        [ReturnStatus.Requested],
        ReturnStatus.Approved,
        admin,
        {},
        session,
      );
      if (one.wanted) {
        await this.stock.take(
          this.stockMove(one, one.wanted.variant, admin, {
            type: InventoryMovementType.Sale,
            reason: 'exchange',
          }),
          session,
        );
      }
      await this.record(one, 'return.approve', ReturnStatus.Approved, session);
      await this.tell('return.approved', one, session);
      return updated;
    });
  }

  /**
   * No, and why. Also after a yes: it never came, or it came worn. The new
   * piece of an exchange goes back to the stock.
   */
  async reject(returnNumber: string, admin: AuthenticatedUser, answer: string) {
    const one = await this.find(returnNumber);
    return this.connection.transaction(async (session) => {
      const updated = await this.move(
        one,
        [one.status].filter((status) =>
          [ReturnStatus.Requested, ReturnStatus.Approved].includes(status),
        ),
        ReturnStatus.Rejected,
        admin,
        { answer },
        session,
      );
      if (one.wanted && one.status === ReturnStatus.Approved) {
        await this.stock.giveBack(
          this.stockMove(one, one.wanted.variant, admin, {
            type: InventoryMovementType.Release,
            reason: 'exchange refused',
          }),
          session,
        );
      }
      await this.record(one, 'return.reject', ReturnStatus.Rejected, session, {
        reason: answer,
      });
      await this.tell('return.rejected', one, session);
      return updated;
    });
  }

  /**
   * The old piece is here. Its stock, the exact money, and the order itself
   * when nothing of it is left: one transaction. The payment company is asked
   * after it, never inside.
   */
  async receive(
    returnNumber: string,
    admin: AuthenticatedUser,
    restock: boolean,
  ) {
    const one = await this.find(returnNumber);
    const { via } = await this.connection.transaction(async (session) => {
      const order = await lockForReturns(this.orders, one.order, session);
      const before = (
        await this.returns.find({ order: one.order }).session(session).exec()
      ).filter(isRefunded);
      const refund = this.refundOf(order, before, one);
      const restocked =
        restock &&
        (await this.stock.giveBack(
          this.stockMove(one, one.item.variant, admin, {
            type: InventoryMovementType.Return,
            reason: one.kind === ReturnKind.Exchange ? 'exchange' : 'returned',
          }),
          session,
        ));
      await this.move(
        one,
        [ReturnStatus.Approved],
        ReturnStatus.Received,
        admin,
        {
          restocked,
          'refund.amount': refund.amount,
          'refund.status': refund.status,
          'refund.via': refund.via,
        },
        session,
      );
      if (
        one.kind === ReturnKind.Refund &&
        pieces([...before, one]) === pieces(order.items)
      ) {
        await this.closeOrder(order, admin, session);
      }
      await this.record(
        one,
        one.kind === ReturnKind.Refund ? 'return.refund' : 'return.receive',
        ReturnStatus.Received,
        session,
        { restocked, ...(refund.via && { amount: refund.amount }) },
      );
      return refund;
    });
    if (via === RefundVia.Card) await this.askProvider(one.returnNumber);
    return this.find(returnNumber);
  }

  /** The payment company didn't answer, or was never reached: once more. */
  async refundAgain(returnNumber: string) {
    const one = await this.waitsFor(returnNumber, RefundVia.Card);
    await this.askProvider(one.returnNumber);
    return this.find(returnNumber);
  }

  /** Cash: a person gave it to her, however they agreed on the phone. */
  async moneyGiven(returnNumber: string) {
    const one = await this.waitsFor(returnNumber, RefundVia.Cash);
    await this.connection.transaction(async (session) => {
      const { modifiedCount } = await this.returns
        .updateOne(
          { _id: one._id, 'refund.status': RefundStatus.Pending },
          { $set: { 'refund.status': RefundStatus.Done } },
          { session },
        )
        .exec();
      if (modifiedCount === 0) throw notWaiting();
      await this.refunds.finish(one, null, session);
      await this.audit.record(
        {
          action: 'return.money_given',
          target: { kind: 'return', id: one.returnNumber },
          changes: { amount: one.refund.amount },
        },
        session,
      );
    });
    return this.find(returnNumber);
  }

  // ================================================================ internals

  private refundOf(
    order: OrderDocument,
    before: ReturnRequestDocument[],
    one: ReturnRequestDocument,
  ) {
    if (one.kind === ReturnKind.Exchange) {
      return { amount: 0, status: RefundStatus.None, via: null };
    }
    const amount = refundWithDelivery(order, before, one);
    if (amount === 0) {
      // A coupon paid all of it.
      return { amount, status: RefundStatus.Done, via: null };
    }
    const paidByCard =
      order.paymentMethod === PaymentMethod.Card &&
      order.paymentStatus === OrderPaymentStatus.Paid;
    return {
      amount,
      status: RefundStatus.Pending,
      via: paidByCard ? RefundVia.Card : RefundVia.Cash,
    };
  }

  private async closeOrder(
    order: OrderDocument,
    admin: AuthenticatedUser,
    session: ClientSession,
  ) {
    await this.orders
      .updateOne(
        { _id: order._id, status: OrderStatus.Delivered },
        {
          $set: { status: OrderStatus.Returned },
          $push: {
            statusHistory: {
              from: OrderStatus.Delivered,
              to: OrderStatus.Returned,
              at: new Date(),
              by: new Types.ObjectId(admin.userId),
              byRole: admin.role,
              reason: 'all returned',
            },
          },
        },
        { session },
      )
      .exec();
  }

  private async askProvider(returnNumber: string): Promise<void> {
    if (await this.refunds.askProvider(returnNumber)) return;
    throw new ApiException(
      HttpStatus.BAD_GATEWAY,
      'PAYMENT_PROVIDER_UNAVAILABLE',
      'The refund was recorded but the payment service did not answer. Try again.',
    );
  }

  private async waitsFor(returnNumber: string, via: RefundVia) {
    const one = await this.find(returnNumber);
    if (one.refund.via !== via || one.refund.status !== RefundStatus.Pending) {
      throw notWaiting();
    }
    return one;
  }

  /** Two admins at once: only one wins. */
  private async move(
    one: ReturnRequestDocument,
    from: ReturnStatus[],
    to: ReturnStatus,
    admin: AuthenticatedUser,
    set: Filter,
    session: ClientSession,
  ): Promise<ReturnRequestDocument> {
    const updated = await this.returns
      .findOneAndUpdate(
        { _id: one._id, status: { $in: from } },
        {
          $set: { ...set, status: to },
          $push: {
            history: {
              to,
              at: new Date(),
              by: new Types.ObjectId(admin.userId),
              byRole: admin.role,
            },
          },
        },
        { returnDocument: 'after', session },
      )
      .exec();
    if (updated) return updated;
    const current = await this.returns
      .findById(one._id)
      .session(session)
      .orFail()
      .exec();
    throw returnChanged(current.status);
  }

  private stockMove(
    one: ReturnRequestDocument,
    variant: Types.ObjectId,
    admin: AuthenticatedUser,
    why: { type: InventoryMovementType; reason: string },
  ) {
    const { quantity, returnNumber, item } = one;
    return {
      ...why,
      variant,
      quantity,
      returnNumber,
      by: admin.userId,
      name: item.name,
    };
  }

  private record(
    { returnNumber, status, orderNumber }: ReturnRequestDocument,
    action: string,
    to: ReturnStatus,
    session: ClientSession,
    more: Record<string, string | number | boolean> = {},
  ): Promise<void> {
    return this.audit.record(
      {
        action,
        target: { kind: 'return', id: returnNumber },
        changes: { status: { from: status, to }, orderNumber, ...more },
      },
      session,
    );
  }

  private tell(
    type: string,
    { returnNumber }: ReturnRequestDocument,
    session: ClientSession,
  ) {
    return this.outbox.add(
      type,
      { returnNumber },
      session,
      `${type}:${returnNumber}`,
    );
  }
}

const notWaiting = () =>
  new ApiException(
    HttpStatus.CONFLICT,
    'RETURN_NOT_REFUNDABLE',
    'This request does not wait for money',
  );
