import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { createHash } from 'node:crypto';
import { Connection, Model, Types } from 'mongoose';
import { AddressesService } from '../addresses/addresses.service';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { CartLineStatus, CartNoticeCode } from '../cart/cart.constants';
import { CartService } from '../cart/cart.service';
import { ApiException } from '../common/errors/api-exception';
import { InventoryMovementType } from '../products/enums/inventory-movement-type.enum';
import { ProductStatus } from '../products/enums/product-status.enum';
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
import { CheckoutDto } from './dto/checkout.dto';
import { OrderNumberService } from './order-number.service';
import { OrderStatus } from './order-state';
import { Order, OrderDocument, OrderItem } from './schemas/order.schema';

type LeanVariant = ProductVariant & { _id: Types.ObjectId };
type LeanProduct = Product & { _id: Types.ObjectId };

const isDuplicateKey = (error: unknown) =>
  typeof error === 'object' &&
  error !== null &&
  (error as { code?: number }).code === 11000;

export interface CheckoutResult {
  order: OrderDocument;
  /** false = idempotent replay of an order created by an earlier request. */
  created: boolean;
}

@Injectable()
export class CheckoutService {
  private readonly shippingFee: number;
  private readonly freeShippingThreshold: number;

  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    @InjectModel(ProductVariant.name)
    private readonly variantModel: Model<ProductVariantDocument>,
    @InjectModel(Product.name)
    private readonly productModel: Model<ProductDocument>,
    @InjectModel(InventoryMovement.name)
    private readonly movementModel: Model<InventoryMovementDocument>,
    private readonly cartService: CartService,
    private readonly addressesService: AddressesService,
    private readonly orderNumbers: OrderNumberService,
    config: ConfigService,
  ) {
    this.shippingFee = Number(config.getOrThrow('SHIPPING_FEE'));
    this.freeShippingThreshold = Number(
      config.getOrThrow('FREE_SHIPPING_THRESHOLD'),
    );
  }

  async checkout(
    user: AuthenticatedUser,
    idempotencyKey: string,
    dto: CheckoutDto,
  ): Promise<CheckoutResult> {
    const userId = new Types.ObjectId(user.userId);
    const requestHash = this.hashRequest(dto);

    // ---- 1. Idempotent replay: this key was already used by this user.
    const previous = await this.findByKey(userId, idempotencyKey);
    if (previous) {
      return this.replay(previous, requestHash);
    }

    // ---- 2. Address (must be the user's own: else 404).
    const address = await this.addressesService.findOwned(
      user.userId,
      dto.addressId,
    );

    // ---- 3. Cart, recomputed from the catalog (same rules as GET /cart).
    const { cartId, view } = await this.cartService.getCheckoutCart(
      user.userId,
    );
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

    // ---- 4. Snapshot every line from the catalog, and compute the totals.
    const items = await this.snapshotLines(
      view.items.map((i) => ({
        variant: new Types.ObjectId(i.variantId),
        quantity: i.quantity,
      })),
    );
    const subtotal = items.reduce((sum, i) => sum + i.lineTotal, 0);
    const shippingFee =
      subtotal >= this.freeShippingThreshold ? 0 : this.shippingFee;
    const total = subtotal + shippingFee;
    if (total !== dto.expectedTotal) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        'TOTAL_CHANGED',
        'The total has changed. Please review your order.',
        { expectedTotal: dto.expectedTotal, subtotal, shippingFee, total },
      );
    }

    // ---- 5. Order number: OUTSIDE the transaction (see OrderNumberService).
    const orderNumber = await this.orderNumbers.next();

    // ---- 6. The transaction: stock + ledger + order + empty cart, or nothing.
    try {
      const order = await this.connection.transaction(async (session) => {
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
              { new: true, session },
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
          movements.push({
            variant: line.variant,
            type: InventoryMovementType.Sale,
            quantity: -line.quantity,
            balanceAfter: updated.stock,
            reason: 'checkout',
            refType: 'order',
            refId: orderNumber,
            createdBy: userId,
          });
        }
        await this.movementModel.insertMany(movements, { session });

        const [created] = await this.orderModel.create(
          [
            {
              orderNumber,
              user: userId,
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
              shippingFee,
              total,
              currency: view.currency,
              paymentMethod: dto.paymentMethod,
              status: OrderStatus.Pending,
              statusHistory: [
                {
                  from: null,
                  to: OrderStatus.Pending,
                  at: new Date(),
                  by: userId,
                  byRole: user.role,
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
        // No emails or HTTP calls in here: this callback can be retried.
        return created;
      });
      return { order, created: true };
    } catch (error) {
      // A parallel request with the SAME key won the race to the unique
      // index. Our transaction was rolled back (stock untouched); answer
      // with the order the winner created.
      if (isDuplicateKey(error)) {
        const winner = await this.findByKey(userId, idempotencyKey);
        if (winner) {
          return this.replay(winner, requestHash);
        }
      }
      throw error;
    }
  }

  // ---------------------------------------------------------------------------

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
        sku: variant.sku,
        options,
        image: variant.images?.[0] ?? product.coverImage ?? null,
        unitPrice: variant.price,
        discountType: discount.discountType,
        discountValue: discount.discountValue,
        finalUnitPrice,
        quantity: line.quantity,
        lineTotal: finalUnitPrice * line.quantity,
      };
    });
  }

  private findByKey(userId: Types.ObjectId, idempotencyKey: string) {
    return this.orderModel.findOne({ user: userId, idempotencyKey }).exec();
  }

  private replay(order: OrderDocument, requestHash: string): CheckoutResult {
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
  private hashRequest(dto: CheckoutDto): string {
    const fingerprint = JSON.stringify({
      addressId: dto.addressId,
      paymentMethod: dto.paymentMethod,
      expectedTotal: dto.expectedTotal,
      notes: dto.notes ?? null,
    });
    return createHash('sha256').update(fingerprint).digest('hex');
  }
}
