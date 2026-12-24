import {
  BadRequestException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { ApiException } from '../../common/errors/api-exception';
import { STANDARD_RETURN_DAYS } from '../../delivery/return-days';
import { OutboxService } from '../../outbox/outbox.service';
import { ReturnShipping } from '../../shop-settings/schemas/shop-settings.schema';
import { ShopSettingsService } from '../../shop-settings/shop-settings.service';
import { OrderNumberService } from '../order-number.service';
import { OrderStatus } from '../order-state';
import { Order, OrderDocument } from '../schemas/order.schema';
import type { AskReturnDto } from './dto';
import { pieces, refundFor, refundWithDelivery } from './return-money';
import { ReturnOptionsService } from './return-options.service';
import {
  askUntil,
  FAULT_DAYS,
  isOurFault,
  RETURN_OVER,
  ReturnKind,
  ReturnStatus,
} from './return-state';
import {
  ReturnPiece,
  ReturnRequest,
  ReturnRequestDocument,
} from './return.schema';

/**
 * The customer's side: what can she send back, and asking for it. The order
 * is always found by its caller first (her account, or the key of her link),
 * so nothing here can reach somebody else's.
 */
@Injectable()
export class ReturnsService {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(ReturnRequest.name)
    private readonly returns: Model<ReturnRequestDocument>,
    @InjectModel(Order.name) private readonly orders: Model<OrderDocument>,
    private readonly options: ReturnOptionsService,
    private readonly settings: ShopSettingsService,
    private readonly numbers: OrderNumberService,
    private readonly outbox: OutboxService,
  ) {}

  /** Everything the page needs: until when, which pieces, for what. */
  async about(order: OrderDocument) {
    const [requests, options, { returnShipping }] = await Promise.all([
      this.returns.find({ order: order._id }).sort({ createdAt: -1 }).exec(),
      this.options.of(order.items),
      this.settings.current(),
    ]);
    const isHere = order.status === OrderStatus.Delivered;
    const { until, faultUntil } = limits(order);
    return {
      orderNumber: order.orderNumber,
      until: isHere ? until : null,
      /** Longer: broken, or not what she ordered. */
      faultUntil: isHere ? faultUntil : null,
      /** Who pays the courier when she changed her mind. */
      returnShipping,
      items: order.items.map((item) => {
        const variant = String(item.variant);
        const mine = requests.filter((one) => one.item.variant.equals(variant));
        const left = item.quantity - pieces(mine.filter(isTaken));
        const already = pieces(mine.filter(isRefunded));
        return {
          variant,
          left,
          /** For 1 piece, for 2...: what goes back, without the delivery. */
          refunds: Array.from({ length: left }, (_, i) =>
            refundFor(order, variant, already, i + 1),
          ),
          options: (options.get(variant) ?? []).map(({ stock, ...one }) => ({
            ...one,
            variant: String(one.variant),
            most: Math.min(stock, left),
          })),
        };
      }),
      requests: requests.map(customerReturn),
    };
  }

  async ask(order: OrderDocument, dto: AskReturnDto) {
    const { kind, reason, quantity } = dto;
    const item = order.items.find(({ variant }) =>
      variant.equals(dto.variantId),
    );
    if (!item) throw new NotFoundException('This item is not in the order');
    if (order.status !== OrderStatus.Delivered) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        'RETURN_NOT_POSSIBLE',
        'Only an order that arrived can be exchanged or returned',
        { status: order.status },
      );
    }
    const ourFault = isOurFault(reason);
    const { until, faultUntil } = limits(order);
    const last = ourFault ? faultUntil : until;
    if (!last || last.getTime() < Date.now()) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        'RETURN_TOO_LATE',
        'The time to exchange or return this order is over',
        { until: last },
      );
    }
    const wanted =
      kind === ReturnKind.Exchange
        ? await this.wantedPiece(order, dto, ourFault)
        : null;
    const { returnShipping } = await this.settings.load();
    // Outside the transaction, like the number of an order: a gap is fine.
    const returnNumber = await this.numbers.next(new Date(), 'return');

    return this.connection.transaction(async (session) => {
      // Two requests at the same moment both write here, so the second waits
      // for the first and then counts its pieces too.
      await lockForReturns(this.orders, order._id, session);
      const before = await this.returns
        .find({ order: order._id })
        .session(session)
        .exec();
      const left =
        item.quantity -
        pieces(
          before.filter(
            (one) => one.item.variant.equals(item.variant) && isTaken(one),
          ),
        );
      if (quantity > left) {
        throw new ApiException(
          HttpStatus.CONFLICT,
          'RETURN_NOTHING_LEFT',
          'These pieces are already in another request',
          { left },
        );
      }
      const [created] = await this.returns.create(
        [
          {
            returnNumber,
            order: order._id,
            orderNumber: order.orderNumber,
            customerName: order.shippingAddress.fullName,
            customerPhone: order.shippingAddress.phone,
            kind,
            reason,
            note: dto.note || null,
            item: {
              variant: item.variant,
              product: item.product,
              name: item.name,
              nameAr: item.nameAr,
              sku: item.sku,
              options: item.options,
              size: plain(item.size),
              color: plain(item.color),
              image: item.image,
            },
            quantity,
            wanted,
            shippingPaidBy: ourFault ? ReturnShipping.Shop : returnShipping,
            refund: {
              amount:
                kind === ReturnKind.Refund
                  ? refundWithDelivery(order, before.filter(isRefunded), {
                      item,
                      quantity,
                      reason,
                    })
                  : 0,
            },
            history: [
              {
                to: ReturnStatus.Requested,
                at: new Date(),
                by: order.user,
                byRole: order.user ? 'user' : 'guest',
              },
            ],
          },
        ],
        { session },
      );
      await this.outbox.add(
        'return.requested',
        { returnNumber },
        session,
        `return.requested:${returnNumber}`,
      );
      return customerReturn(created);
    });
  }

  /** Only until we answered: after that a courier may be on the way. */
  async cancel(order: OrderDocument, returnNumber: string) {
    const mine = {
      order: order._id,
      returnNumber: returnNumber.trim().toUpperCase(),
    };
    const updated = await this.returns
      .findOneAndUpdate(
        { ...mine, status: ReturnStatus.Requested },
        {
          $set: { status: ReturnStatus.Cancelled },
          $push: {
            history: {
              to: ReturnStatus.Cancelled,
              at: new Date(),
              by: order.user,
              byRole: order.user ? 'user' : 'guest',
            },
          },
        },
        { returnDocument: 'after' },
      )
      .exec();
    if (updated) return customerReturn(updated);
    const current = await this.returns.findOne(mine).exec();
    if (!current) throw new NotFoundException('Request not found');
    throw returnChanged(current.status);
  }

  private async wantedPiece(
    order: OrderDocument,
    { variantId, wantedVariantId, quantity }: AskReturnDto,
    ourFault: boolean,
  ): Promise<ReturnPiece> {
    if (!wantedVariantId) {
      throw new BadRequestException('wantedVariantId is needed to exchange');
    }
    const options = (await this.options.of(order.items)).get(variantId) ?? [];
    const found = options.find(({ variant }) =>
      variant.equals(wantedVariantId),
    );
    // The very same one makes sense only when hers is broken.
    if (
      !found ||
      found.stock < quantity ||
      (!ourFault && wantedVariantId === variantId)
    ) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        'EXCHANGE_NOT_POSSIBLE',
        'This size or color is not available for an exchange',
        { wantedVariantId },
      );
    }
    const { variant, sku, options: words, size, color } = found;
    return { variant, sku, options: words, size, color };
  }
}

/** Her pieces are in this request, or gone with it. */
const isTaken = ({ status }: ReturnRequest) => !RETURN_OVER.includes(status);
export const isRefunded = ({ kind, status }: ReturnRequest) =>
  kind === ReturnKind.Refund && status === ReturnStatus.Received;

function limits(order: OrderDocument) {
  const days = order.returnDays ?? STANDARD_RETURN_DAYS;
  return {
    until: askUntil(order.statusHistory, days),
    faultUntil: askUntil(order.statusHistory, Math.max(days, FAULT_DAYS)),
  };
}

/** Everything that counts pieces of an order takes its turn here. */
export const lockForReturns = (
  orders: Model<OrderDocument>,
  _id: Types.ObjectId,
  session: ClientSession,
) =>
  orders
    .findOneAndUpdate(
      { _id },
      { $inc: { returnsVersion: 1 } },
      { returnDocument: 'after', session },
    )
    .orFail()
    .exec();

export const returnChanged = (status: ReturnStatus) =>
  new ApiException(
    HttpStatus.CONFLICT,
    'RETURN_STATUS_CHANGED',
    `This request is already ${status}`,
    { status },
  );

/** A part of a document as a normal object. */
const plain = <T extends object>(value: T | null): T | null =>
  value && ((value as T & { toObject?: () => T }).toObject?.() ?? { ...value });

/** As she may see it: not who of the staff did what. */
function customerReturn(request: ReturnRequestDocument) {
  const one = request.toObject();
  const { amount, status, via } = one.refund;
  return {
    returnNumber: one.returnNumber,
    kind: one.kind,
    reason: one.reason,
    note: one.note,
    item: one.item,
    quantity: one.quantity,
    wanted: one.wanted,
    shippingPaidBy: one.shippingPaidBy,
    status: one.status,
    answer: one.answer,
    refund: { amount, status, via },
    history: one.history.map(({ to, at }) => ({ to, at })),
    createdAt: one.createdAt,
  };
}
