import { lineImage } from '../uploads/image-set';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { createHash, randomBytes } from 'node:crypto';
import { Connection, Model, Types } from 'mongoose';
import { AddressesService } from '../addresses/addresses.service';
import { mobileForms } from '../addresses/governorates';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { CartLineStatus, CartNoticeCode } from '../cart/cart.constants';
import { type CartOwner, CartService } from '../cart/cart.service';
import { DeliveryService } from '../delivery/delivery.service';
import { ApiException } from '../common/errors/api-exception';
import { TooManyRequestsException } from '../common/errors/too-many-requests.exception';
import { RateLimiterService } from '../common/rate-limit/rate-limiter.service';
import { RATE_LIMITS } from '../common/rate-limit/rate-limits';
import { ShopSettingsService } from '../shop-settings/shop-settings.service';
import { InventoryMovementType } from '../products/enums/inventory-movement-type.enum';
import { ProductStatus } from '../products/enums/product-status.enum';
import { AttributesService } from '../attributes/attributes.service';
import { shownColor, shownSize } from '../attributes/option-lists';
import {
  computeEffectivePrice,
  effectiveDiscountFor,
} from '../products/pricing';
import {
  InventoryMovement,
  InventoryMovementDocument,
} from '../products/schemas/inventory-movement.schema';
import {
  ProductVariant,
  ProductVariantDocument,
} from '../products/schemas/product-variant.schema';
import { Product, ProductDocument } from '../products/schemas/product.schema';
import { OutboxService } from '../outbox/outbox.service';
import { PaymentAttemptsService } from '../payments/payment-attempts.service';
import { PaymentDocument } from '../payments/schemas/payment.schema';
import { CheckoutDto, GuestCheckoutDto } from './dto/checkout.dto';
import { OrderNumberService } from './order-number.service';
import { OrderStatus, PaymentMethod } from './order-state';
import {
  Order,
  OrderDocument,
  OrderItem,
  ShippingAddress,
} from './schemas/order.schema';
import {
  NOT_DELETED,
  User,
  type UserDocument,
} from '../users/schemas/user.schema';
import { ProductSummaryService } from '../products/product-summary.service';
import {
  CouponsService,
  type CouponUser,
  type LeanCoupon,
} from '../coupons/coupons.service';
import { computeTotals } from './totals';

/** Decision 8: open cash-on-delivery orders one customer may have at once. */
export const MAX_OPEN_COD_ORDERS = 3;
/** Orders that wait for a payment at a kiosk: they hold stock for a day. */
export const MAX_OPEN_VOUCHERS = 3;
/** "Open": placed, not yet shipped, delivered or cancelled. */
const OPEN_COD_STATUSES = [OrderStatus.Pending, OrderStatus.Confirmed];
/** Pieces in one cash order without an account. */
export const MAX_PIECES_GUEST_COD = 30;

/** What an account and a guest both choose. */
type OrderRequest = Omit<CheckoutDto, 'addressId'>;

/** Who is buying: the only thing that differs between the two checkouts. */
interface Buyer {
  /** null: a guest. */
  userId: Types.ObjectId | null;
  role: string;
  email: string | null;
  cart: CartOwner;
  /** Asked only for a new order: an old address may be gone on a retry. */
  address: () => Promise<ShippingAddress>;
  coupon: () => CouponUser;
  /** "How many orders in this hour?" */
  counter: { name: string; id: string; limit: number; seconds: number };
}

type LeanVariant = ProductVariant & { _id: Types.ObjectId };
type LeanProduct = Product & { _id: Types.ObjectId };

const isDuplicateKey = (error: unknown) =>
  typeof error === 'object' &&
  error !== null &&
  (error as { code?: number }).code === 11000;

export interface CheckoutResult {
  /** A guest's has its accessToken loaded. */
  order: OrderDocument;
  /** false = idempotent replay of an order created by an earlier request. */
  created: boolean;
  /** Card orders: the attempt to pay with (null = provider unreachable). */
  payment: PaymentDocument | null;
  notices: { code: string }[];
}

@Injectable()
export class CheckoutService {
  private readonly paymentDeadlineMs: number;
  private readonly takesCards: boolean;

  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    @InjectModel(ProductVariant.name)
    private readonly variantModel: Model<ProductVariantDocument>,
    @InjectModel(Product.name)
    private readonly productModel: Model<ProductDocument>,
    @InjectModel(InventoryMovement.name)
    private readonly movementModel: Model<InventoryMovementDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    private readonly cartService: CartService,
    private readonly addressesService: AddressesService,
    private readonly orderNumbers: OrderNumberService,
    private readonly paymentAttempts: PaymentAttemptsService,
    private readonly outbox: OutboxService,
    private readonly summaries: ProductSummaryService,
    private readonly rateLimiter: RateLimiterService,
    private readonly coupons: CouponsService,
    private readonly attributes: AttributesService,
    private readonly delivery: DeliveryService,
    private readonly settings: ShopSettingsService,
    config: ConfigService,
  ) {
    this.paymentDeadlineMs =
      Number(config.getOrThrow('PAYMENT_DEADLINE_MINUTES')) * 60_000;
    this.takesCards = config.getOrThrow<boolean>('CARD_PAYMENTS');
  }

  /** A customer with an account: her cart, one of her addresses. */
  checkout(
    user: AuthenticatedUser,
    idempotencyKey: string,
    dto: CheckoutDto,
  ): Promise<CheckoutResult> {
    return this.place(
      {
        userId: new Types.ObjectId(user.userId),
        role: user.role,
        email: user.email,
        cart: { userId: user.userId },
        // Must be her own: else 404.
        address: () =>
          this.addressesService.findOwned(user.userId, dto.addressId),
        coupon: () => ({ userId: user.userId }),
        counter: {
          name: 'checkout-user',
          id: user.userId,
          ...RATE_LIMITS.checkoutUser,
        },
      },
      idempotencyKey,
      dto,
      { addressId: dto.addressId },
    );
  }

  /**
   * Without an account (website, decision 2): name, mobile and address. The
   * order gets a secret key, her only way back to it.
   */
  guestCheckout(
    guest: { cartToken?: string; ip: string },
    idempotencyKey: string,
    dto: GuestCheckoutDto,
  ): Promise<CheckoutResult> {
    return this.place(
      {
        userId: null,
        role: 'guest',
        email: dto.email ?? null,
        cart: { guestToken: guest.cartToken },
        address: () => Promise.resolve(dto.address),
        coupon: () => ({ phone: dto.address.phone }),
        counter: {
          name: 'checkout-guest',
          id: guest.ip,
          ...RATE_LIMITS.checkoutGuest,
        },
      },
      idempotencyKey,
      dto,
      // The cart's secret is part of it: guests share the "no user" of the
      // idempotency index, so a guessed key alone must open nobody's order.
      {
        address: { ...dto.address },
        email: dto.email ?? null,
        cartToken: guest.cartToken ?? null,
      },
    );
  }

  private async place(
    buyer: Buyer,
    idempotencyKey: string,
    dto: OrderRequest,
    fingerprint: Record<string, unknown>,
  ): Promise<CheckoutResult> {
    const { userId } = buyer;
    const requestHash = this.hashRequest(dto, fingerprint);

    // ---- 1. Idempotent replay: this key was already used by this buyer.
    const previous = await this.findByKey(userId, idempotencyKey);
    if (previous) {
      return this.withPayment(
        this.replay(previous, requestHash),
        buyer.email,
        idempotencyKey,
      );
    }

    if (dto.paymentMethod === PaymentMethod.Card && !this.takesCards) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        'CARD_PAYMENTS_OFF',
        'We only take cash on delivery at the moment',
      );
    }

    // ---- 2. Limits (OWASP API6): an order reserves stock at once, so nobody
    // can place them without end. Then the address, and do we go there?
    await this.assertBelowHourlyLimit(buyer);
    const address = await buyer.address();
    if (dto.paymentMethod === PaymentMethod.CashOnDelivery) {
      await this.assertFewOpenOrders(userId, address.phone);
    } else {
      await this.assertFewVouchers(userId, address.phone);
    }
    const delivery = await this.delivery.forOrder(address.governorate);

    // ---- 3. Cart, recomputed from the catalog (same rules as GET /cart).
    const { cartId, view } = await this.cartService.getCheckoutCart(buyer.cart);
    if (!cartId || view.items.length === 0) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        'CART_EMPTY',
        'Your cart is empty',
      );
    }
    const notReady = view.items.filter((i) => i.status !== CartLineStatus.Ok);
    if (notReady.length > 0) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        'CART_NOT_READY',
        'Some items in your cart need your attention',
        {
          notices: view.notices.filter(
            (n) => n.code !== CartNoticeCode.PriceChanged,
          ),
        },
      );
    }

    // One fake cash order must not empty the shop. An account has a history,
    // and a card pays before we pack anything.
    if (
      !userId &&
      dto.paymentMethod === PaymentMethod.CashOnDelivery &&
      view.itemCount > MAX_PIECES_GUEST_COD
    ) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        'GUEST_ORDER_TOO_BIG',
        `Without an account, at most ${MAX_PIECES_GUEST_COD} pieces in one cash order`,
        { max: MAX_PIECES_GUEST_COD },
      );
    }

    // ---- 4. Snapshot every line from the catalog, and compute the totals.
    const items = await this.snapshotLines(
      view.items.map((i) => ({
        variant: new Types.ObjectId(i.variantId),
        quantity: i.quantity,
      })),
    );
    const subtotal = items.reduce((sum, i) => sum + i.lineTotal, 0);

    // ---- 4b. The coupon (Phase 9). A READ check here (400 with the reason);
    // the real guarantee is the conditional update in the transaction.
    let applied: { coupon: LeanCoupon; discount: number } | null = null;
    if (dto.couponCode) {
      applied = await this.coupons.check(
        dto.couponCode,
        subtotal,
        buyer.coupon(),
      );
    }
    // ---- 4c. Wrapped as a gift, at today's price.
    const giftWrap = dto.giftWrap
      ? {
          price: await this.giftWrapPrice(),
          message: dto.giftWrap.message ?? null,
        }
      : null;
    const { couponDiscount, shippingFee, total } = computeTotals(
      subtotal,
      applied?.discount ?? 0,
      delivery,
      giftWrap?.price,
    );
    if (total !== dto.expectedTotal) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        'TOTAL_CHANGED',
        'The total has changed. Please review your order.',
        {
          expectedTotal: dto.expectedTotal,
          subtotal,
          couponDiscount,
          shippingFee,
          total,
        },
      );
    }

    // ---- 5. Order number: OUTSIDE the transaction (see OrderNumberService).
    const orderNumber = await this.orderNumbers.next();

    // Card orders: stock is RESERVED until paid, released at the deadline.
    const isCard = dto.paymentMethod === PaymentMethod.Card;
    const initialStatus = isCard
      ? OrderStatus.AwaitingPayment
      : OrderStatus.Pending;
    const movementType = isCard
      ? InventoryMovementType.Reservation
      : InventoryMovementType.Sale;

    // Known before the insert: the coupon's redemption row points to it.
    const orderId = new Types.ObjectId();

    // ---- 6. The transaction: coupon + stock + ledger + order + empty cart,
    // or nothing.
    try {
      const order = await this.connection.transaction(async (session) => {
        // The coupon first: of 500 checkouts racing for the last uses, the
        // losers stop here, before touching any stock.
        if (applied) {
          await this.coupons.redeemInTransaction(
            applied.coupon,
            buyer.coupon(),
            orderId,
            session,
          );
        }
        // Same order for everyone (sorted by id): two checkouts with the same
        // items never wait on each other in opposite orders (deadlock rule).
        const sorted = [...items].sort((a, b) =>
          a.variant.toString().localeCompare(b.variant.toString()),
        );
        const movements: Partial<InventoryMovement>[] = [];
        for (const line of sorted) {
          // Phase 1's atomic conditional update: check + take in one step.
          const updated = await this.variantModel
            .findOneAndUpdate(
              {
                _id: line.variant,
                isActive: true,
                stock: { $gte: line.quantity },
              },
              { $inc: { stock: -line.quantity } },
              { returnDocument: 'after', session },
            )
            .lean<LeanVariant>()
            .exec();
          if (!updated) {
            // Throwing aborts the transaction: stock already taken for the
            // earlier lines is put back automatically.
            throw new ApiException(
              HttpStatus.CONFLICT,
              'OUT_OF_STOCK',
              `Not enough stock for ${line.name}`,
              { variantId: line.variant.toString(), sku: line.sku },
            );
          }
          // Sold the last unit: the product summary may say "out of stock"
          // now. Only on this crossing, so normal checkouts stay cheap.
          await this.summaries.afterStockChange(
            updated.product,
            updated.stock + line.quantity,
            updated.stock,
            session,
          );
          // Low stock: alert on the CROSSING only (before > threshold >= after).
          // Each $inc is atomic, so of two concurrent checkouts only one sees
          // the crossing; selling further below sends nothing; a restock above
          // the threshold re-arms it.
          const before = updated.stock + line.quantity;
          if (
            before > updated.lowStockThreshold &&
            updated.stock <= updated.lowStockThreshold
          ) {
            await this.outbox.add(
              'stock.low',
              {
                variantId: line.variant.toString(),
                sku: line.sku,
                name: line.name,
                stock: updated.stock,
                threshold: updated.lowStockThreshold,
              },
              session,
            );
          }
          movements.push({
            variant: line.variant,
            type: movementType,
            quantity: -line.quantity,
            balanceAfter: updated.stock,
            reason: 'checkout',
            refType: 'order',
            refId: orderNumber,
            createdBy: userId ?? undefined,
          });
        }
        await this.movementModel.insertMany(movements, { session });

        const [created] = await this.orderModel.create(
          [
            {
              _id: orderId,
              orderNumber,
              user: userId,
              ...(userId
                ? {}
                : {
                    guestEmail: buyer.email,
                    accessToken: randomBytes(32).toString('base64url'),
                  }),
              items,
              shippingAddress: {
                fullName: address.fullName,
                phone: address.phone,
                governorate: address.governorate,
                city: address.city,
                street: address.street,
                building: address.building,
                floor: address.floor,
                apartment: address.apartment,
                landmark: address.landmark,
              },
              subtotal,
              couponDiscount,
              coupon: applied
                ? {
                    coupon: applied.coupon._id,
                    code: applied.coupon.code,
                    type: applied.coupon.type,
                    value: applied.coupon.value,
                    discount: applied.discount,
                  }
                : null,
              shippingFee,
              giftWrap,
              deliveryDays: delivery.days,
              returnDays: delivery.returnDays,
              total,
              currency: view.currency,
              paymentMethod: dto.paymentMethod,
              status: initialStatus,
              paymentDeadline: isCard
                ? new Date(Date.now() + this.paymentDeadlineMs)
                : null,
              statusHistory: [
                {
                  from: null,
                  to: initialStatus,
                  at: new Date(),
                  by: userId,
                  byRole: buyer.role,
                  reason: null,
                },
              ],
              idempotencyKey,
              requestHash,
              notes: dto.notes,
            },
          ],
          { session },
        );

        await this.cartService.emptyInTransaction(cartId, session);
        // Google gave us no phone, so an account may have none: now we know
        // it. Not from a gift: that may be the phone of who gets it.
        if (userId && !giftWrap) {
          await this.userModel.updateOne(
            { _id: userId, phone: null, ...NOT_DELETED },
            { phone: address.phone },
            { session },
          );
        }
        // No emails or HTTP calls in here: this callback can be retried.
        // "Tell the customer" is a ROW committed with the order (outbox);
        // the relay and a worker send the email after the commit.
        await this.outbox.add(
          'order.placed',
          { orderNumber },
          session,
          `order.placed:${orderNumber}`,
        );
        return created;
      });
      // Counted only now: a checkout that failed placed nothing.
      const { name, id, limit, seconds } = buyer.counter;
      await this.rateLimiter.hit(name, id, limit, seconds);
      // AFTER the commit: the HTTP call to the provider.
      return this.withPayment(
        { order, created: true },
        buyer.email,
        idempotencyKey,
      );
    } catch (error) {
      // A parallel request with the SAME key won the race to the unique
      // index. Our transaction was rolled back (stock untouched); answer
      // with the order the winner created.
      if (isDuplicateKey(error)) {
        const winner = await this.findByKey(userId, idempotencyKey);
        if (winner) {
          return this.withPayment(
            this.replay(winner, requestHash),
            buyer.email,
            idempotencyKey,
          );
        }
      }
      throw error;
    }
  }

  // ---------------------------------------------------------------------------

  private async giftWrapPrice(): Promise<number> {
    const { giftWrapPrice } = await this.settings.load();
    if (giftWrapPrice === null) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        'NO_GIFT_WRAP',
        'We do not wrap gifts at the moment',
      );
    }
    return giftWrapPrice;
  }

  /** Placed orders per hour: for one account, or for one visitor. */
  private async assertBelowHourlyLimit({ counter }: Buyer): Promise<void> {
    const { name, id, limit } = counter;
    const wait = await this.rateLimiter.blockedFor(name, id, limit);
    if (wait > 0) {
      throw new TooManyRequestsException(wait);
    }
  }

  /**
   * At most 3 OPEN cash orders: for one account, and without an account for
   * one mobile (all its orders count, also those of an account). Card orders
   * aren't counted: unpaid ones give their stock back by themselves.
   * (A soft limit: two checkouts at the very same moment can both pass.)
   */
  private async assertFewOpenOrders(
    userId: Types.ObjectId | null,
    phone: string,
  ): Promise<void> {
    const open = await this.orderModel.countDocuments({
      ...this.ordersOf(userId, phone),
      paymentMethod: PaymentMethod.CashOnDelivery,
      status: { $in: OPEN_COD_STATUSES },
    });
    if (open < MAX_OPEN_COD_ORDERS) return;
    throw new ApiException(
      HttpStatus.CONFLICT,
      'TOO_MANY_OPEN_ORDERS',
      'Too many orders are waiting for delivery. Please wait for one to arrive, or cancel one.',
      // Anybody can type anybody's mobile: then we don't say how many.
      userId ? { open, max: MAX_OPEN_COD_ORDERS } : undefined,
    );
  }

  /** The same limit for orders that wait for their Fawry number to be paid. */
  private async assertFewVouchers(
    userId: Types.ObjectId | null,
    phone: string,
  ): Promise<void> {
    const open = await this.orderModel.countDocuments({
      ...this.ordersOf(userId, phone),
      status: OrderStatus.AwaitingPayment,
      voucher: { $ne: null },
    });
    if (open < MAX_OPEN_VOUCHERS) return;
    throw new ApiException(
      HttpStatus.CONFLICT,
      'TOO_MANY_UNPAID_ORDERS',
      'Too many orders are waiting for their payment. Please pay one, or cancel one.',
      userId ? { open, max: MAX_OPEN_VOUCHERS } : undefined,
    );
  }

  /** Without an account, all orders for one mobile. */
  private ordersOf(userId: Types.ObjectId | null, phone: string) {
    return userId
      ? { user: userId }
      : { 'shippingAddress.phone': { $in: mobileForms(phone) } };
  }

  /** Copies what the order must remember, read fresh from the catalog. */
  private async snapshotLines(
    lines: { variant: Types.ObjectId; quantity: number }[],
  ): Promise<OrderItem[]> {
    const variants = await this.variantModel
      .find({ _id: { $in: lines.map((l) => l.variant) } })
      .lean<LeanVariant[]>()
      .exec();
    const products = await this.productModel
      .find({ _id: { $in: variants.map((v) => v.product) } })
      .lean<LeanProduct[]>()
      .exec();
    const lists = await this.attributes.listsFor(variants);
    const variantById = new Map(variants.map((v) => [v._id.toString(), v]));
    const productById = new Map(products.map((p) => [p._id.toString(), p]));

    return lines.map((line) => {
      const variant = variantById.get(line.variant.toString());
      const product = variant
        ? productById.get(variant.product.toString())
        : undefined;
      if (
        !variant ||
        !product ||
        !variant.isActive ||
        product.status !== ProductStatus.Published
      ) {
        // Changed in the milliseconds since the cart check.
        throw new ApiException(
          HttpStatus.CONFLICT,
          'CART_NOT_READY',
          'Some items in your cart need your attention',
          {
            notices: [
              {
                code: CartNoticeCode.ItemUnavailable,
                variantId: line.variant.toString(),
              },
            ],
          },
        );
      }
      const discount = effectiveDiscountFor(variant, product);
      const finalUnitPrice = computeEffectivePrice(variant.price, discount);
      const options =
        variant.options instanceof Map
          ? Object.fromEntries(variant.options)
          : { ...variant.options };
      return {
        variant: variant._id,
        product: product._id,
        name: product.name,
        nameAr: product.nameAr ?? null,
        sku: variant.sku,
        options,
        // The schema keeps their names only, not the heights.
        size: shownSize(lists, variant.sizeKey),
        color: shownColor(lists, variant.colorKey),
        // The small picture, and which upload it is: the cleanup (Step 7)
        // must never delete a picture an order still shows.
        ...lineImage(variant, product),
        unitPrice: variant.price,
        discountType: discount.discountType,
        discountValue: discount.discountValue,
        finalUnitPrice,
        quantity: line.quantity,
        lineTotal: finalUnitPrice * line.quantity,
      };
    });
  }

  private findByKey(userId: Types.ObjectId | null, idempotencyKey: string) {
    return this.orderModel
      .findOne({ user: userId, idempotencyKey })
      .select('+accessToken')
      .exec();
  }

  /**
   * Card orders get a payment attempt, started AFTER the transaction
   * committed (an HTTP call can't be rolled back or safely retried inside
   * one). Same Idempotency-Key = same attempt, so a replayed checkout gets
   * the same checkout URL, and a replay after a provider failure retries it.
   */
  private async withPayment(
    result: { order: OrderDocument; created: boolean },
    email: string | null,
    idempotencyKey: string,
  ): Promise<CheckoutResult> {
    const { order } = result;
    if (order.paymentMethod !== PaymentMethod.Card) {
      return { ...result, payment: null, notices: [] };
    }
    if (order.status !== OrderStatus.AwaitingPayment) {
      // Already paid (or released): show the latest attempt, start nothing.
      const payment = await this.paymentAttempts.latestFor(order._id);
      return { ...result, payment, notices: [] };
    }
    try {
      const { payment } = await this.paymentAttempts.start(
        order,
        {
          name: order.shippingAddress.fullName,
          email: email ?? '', // the DTO asks a guest with a card for one
          phone: order.shippingAddress.phone,
        },
        idempotencyKey,
      );
      return { ...result, payment, notices: [] };
    } catch {
      // The order exists and its stock is reserved; the app offers
      // "Try again" -> POST /orders/:orderNumber/pay.
      return {
        ...result,
        payment: null,
        notices: [{ code: 'PAYMENT_NOT_STARTED' }],
      };
    }
  }

  private replay(
    order: OrderDocument,
    requestHash: string,
  ): { order: OrderDocument; created: boolean } {
    if (order.requestHash !== requestHash) {
      throw new ApiException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'IDEMPOTENCY_KEY_REUSED',
        'This Idempotency-Key was already used for a different request',
      );
    }
    return { order, created: false };
  }

  /** Fingerprint of what the client asked for (same key + other body = bug). */
  private hashRequest(
    dto: OrderRequest,
    buyer: Record<string, unknown>,
  ): string {
    const fingerprint = JSON.stringify({
      ...buyer,
      paymentMethod: dto.paymentMethod,
      expectedTotal: dto.expectedTotal,
      notes: dto.notes ?? null,
      // Only when there is one: orders placed before coupons existed keep
      // the same fingerprint, so their retries still replay (no 422).
      ...(dto.couponCode
        ? { couponCode: CouponsService.normalizeCode(dto.couponCode) }
        : {}),
    });
    return createHash('sha256').update(fingerprint).digest('hex');
  }
}
