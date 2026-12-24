import { lineImage } from '../uploads/image-set';
import {
  ConflictException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { createHash, randomBytes } from 'node:crypto';
import {
  ClientSession,
  Connection,
  isValidObjectId,
  Model,
  Types,
} from 'mongoose';
import { ApiException } from '../common/errors/api-exception';
import type { Governorate } from '../addresses/governorates';
import { DeliveryService } from '../delivery/delivery.service';
import { computeTotals } from '../orders/totals';
import { ProductStatus } from '../products/enums/product-status.enum';
import { AttributesService } from '../attributes/attributes.service';
import {
  shownColor,
  type ShownColor,
  shownSize,
  type ShownSize,
} from '../attributes/option-lists';
import {
  computeEffectivePrice,
  effectiveDiscountFor,
} from '../products/pricing';
import {
  ProductVariant,
  ProductVariantDocument,
} from '../products/schemas/product-variant.schema';
import { Product, ProductDocument } from '../products/schemas/product.schema';
import {
  CART_CURRENCY,
  CART_LAST_ONES,
  CART_MAX_LINES,
  CART_MAX_QUANTITY_PER_LINE,
  CartLineStatus,
  CartNoticeCode,
  CartRefusal,
  GUEST_CART_TTL_MS,
  USER_CART_TTL_MS,
} from './cart.constants';
import { ShopSettingsService } from '../shop-settings/shop-settings.service';
import { AddCartItemDto } from './dto/cart-item.dto';
import { Cart, CartDocument, CartItem } from './schemas/cart.schema';

/** Who is asking: a logged-in user, a guest with a token, or a new guest. */
export interface CartOwner {
  userId?: string;
  guestToken?: string;
}

export interface CartNotice {
  code: CartNoticeCode;
  variantId?: string;
  [detail: string]: unknown;
}

export interface CartLineView {
  variantId: string;
  productId: string | null;
  name: string | null;
  /** null: the product has no Arabic name. Show `name` instead. */
  nameAr: string | null;
  slug: string | null;
  sku: string | null;
  options: Record<string, string>;
  size: ShownSize;
  color: ShownColor;
  image: string | null;
  quantity: number;
  unitPrice: number | null;
  priceAtAdd: number;
  lineTotal: number;
  status: CartLineStatus;
  /** How many are left, when that's few. null: enough, or none. */
  lastOnes: number | null;
}

export interface CartView {
  items: CartLineView[];
  notices: CartNotice[];
  /** Integer, minor units. Only lines with status "ok" count. */
  subtotal: number;
  itemCount: number;
  /** Without a coupon (see POST /cart/coupon/preview). 0 for nothing. */
  shippingFee: number;
  /** We don't know where to yet, and the price depends on it: "from" this. */
  shippingVaries: boolean;
  total: number;
  /** Delivery is free from here (null: never). "50 EGP more and it's free". */
  freeShippingThreshold: number | null;
  /** What wrapping it as a gift adds to the total. null: not offered. */
  giftWrapPrice: number | null;
  currency: string;
  expiresAt: Date | null;
  /** Returned ONCE, when a guest cart is created. The app must store it. */
  cartToken?: string;
}

type LeanVariant = ProductVariant & { _id: Types.ObjectId };
type LeanProduct = Product & { _id: Types.ObjectId };
type LeanCart = Cart & { _id: Types.ObjectId };

const isDuplicateKey = (error: unknown) =>
  typeof error === 'object' &&
  error !== null &&
  (error as { code?: number }).code === 11000;

const refuse = (code: CartRefusal, message: string, details?: object) =>
  new ApiException(HttpStatus.BAD_REQUEST, code, message, details);
const tooManyOfOne = () =>
  refuse(
    CartRefusal.LineLimit,
    `At most ${CART_MAX_QUANTITY_PER_LINE} of one item per cart`,
    { max: CART_MAX_QUANTITY_PER_LINE },
  );
const tooManyItems = () =>
  refuse(
    CartRefusal.Full,
    `A cart can hold at most ${CART_MAX_LINES} different items`,
    { max: CART_MAX_LINES },
  );

@Injectable()
export class CartService {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(Cart.name) private readonly cartModel: Model<CartDocument>,
    @InjectModel(ProductVariant.name)
    private readonly variantModel: Model<ProductVariantDocument>,
    @InjectModel(Product.name)
    private readonly productModel: Model<ProductDocument>,
    private readonly attributes: AttributesService,
    private readonly delivery: DeliveryService,
    private readonly settings: ShopSettingsService,
  ) {}

  // ===================================================================== read

  /** GET is safe: it never creates or changes a cart. */
  async getCart(owner: CartOwner, governorate?: Governorate) {
    return this.buildView(await this.findCart(owner), governorate);
  }

  /**
   * For checkout: the buyer's cart recomputed from the catalog (same logic as
   * GET /cart), plus its id so checkout can empty it inside its transaction.
   */
  async getCheckoutCart(
    owner: CartOwner,
  ): Promise<{ cartId: Types.ObjectId | null; view: CartView }> {
    const cart = await this.findCart(owner);
    return { cartId: cart?._id ?? null, view: await this.buildView(cart) };
  }

  /** Empties a cart as part of a caller's transaction (checkout). */
  async emptyInTransaction(
    cartId: Types.ObjectId,
    session: ClientSession,
  ): Promise<void> {
    await this.cartModel
      .updateOne({ _id: cartId }, { $set: { items: [] } }, { session })
      .exec();
  }

  // ==================================================================== write

  async addItem(
    owner: CartOwner,
    dto: AddCartItemDto,
    governorate?: Governorate,
  ): Promise<CartView> {
    const variantId = new Types.ObjectId(dto.variantId);
    const { variant, price } = await this.loadPurchasable(variantId);
    this.assertStock(variant, dto.quantity);

    const { cart, newToken } = await this.getOrCreateCart(owner);
    const existing = cart.items.find((i) => i.variant.equals(variantId));
    const wanted = (existing?.quantity ?? 0) + dto.quantity;
    if (wanted > CART_MAX_QUANTITY_PER_LINE) {
      throw tooManyOfOne();
    }
    // Feedback only, NOT a reservation: this check reads the cart and the
    // stock without a lock, so two parallel adds can both pass it. That's
    // acceptable for a cart; checkout re-checks stock atomically.
    this.assertStock(variant, wanted);
    if (!existing && cart.items.length >= CART_MAX_LINES) {
      throw tooManyItems();
    }

    await this.incrementOrPush(
      cart._id,
      variantId,
      dto.quantity,
      price,
      this.nextExpiry(cart),
    );

    const view = await this.buildView(
      await this.cartModel.findById(cart._id).lean<LeanCart>().exec(),
      governorate,
    );
    if (newToken) {
      view.cartToken = newToken;
    }
    return view;
  }

  async updateItem(
    owner: CartOwner,
    variantIdParam: string,
    quantity: number,
    governorate?: Governorate,
  ): Promise<CartView> {
    if (quantity === 0) {
      return this.removeItem(owner, variantIdParam, governorate);
    }
    const variantId = this.parseVariantId(variantIdParam);
    const cart = await this.requireCart(owner);
    if (!cart.items.some((i) => i.variant.equals(variantId))) {
      throw new NotFoundException('Item is not in the cart');
    }
    const { variant, price } = await this.loadPurchasable(variantId);
    this.assertStock(variant, quantity);

    const result = await this.cartModel
      .updateOne(
        { _id: cart._id, 'items.variant': variantId },
        {
          $set: {
            'items.$.quantity': quantity,
            'items.$.priceAtAdd': price,
            expiresAt: this.nextExpiry(cart),
          },
        },
      )
      .exec();
    if (result.matchedCount === 0) {
      throw new NotFoundException('Item is not in the cart');
    }
    return this.buildView(await this.reload(cart._id), governorate);
  }

  /** Idempotent: removing a line that isn't there is not an error. */
  async removeItem(
    owner: CartOwner,
    variantIdParam: string,
    governorate?: Governorate,
  ): Promise<CartView> {
    const variantId = this.parseVariantId(variantIdParam);
    const cart = await this.requireCart(owner);
    await this.cartModel
      .updateOne(
        { _id: cart._id },
        {
          $pull: { items: { variant: variantId } },
          $set: { expiresAt: this.nextExpiry(cart) },
        },
      )
      .exec();
    return this.buildView(await this.reload(cart._id), governorate);
  }

  async clear(owner: CartOwner): Promise<CartView> {
    const cart = await this.findCart(owner);
    if (!cart) {
      return this.buildView(null);
    }
    await this.cartModel
      .updateOne(
        { _id: cart._id },
        { $set: { items: [], expiresAt: this.nextExpiry(cart) } },
      )
      .exec();
    return this.buildView(await this.reload(cart._id));
  }

  // ==================================================================== merge

  /**
   * Merge a guest cart into the user's cart, after login.
   *
   * Rule (business decision, documented in docs/07-cart.md):
   * - same variant in both: quantities are summed, capped at the stock
   *   (when there is stock) and at the per-line maximum
   * - lines in only one cart are kept: the user's lines first, then the
   *   guest's newest lines, up to the line limit
   * - the guest cart is deleted
   *
   * Two documents change, so it's one transaction. Deleting the guest cart
   * in the same transaction makes a retry harmless: the second call finds no
   * guest cart and changes nothing (idempotent).
   */
  async merge(userId: string, guestToken: string): Promise<CartView> {
    const guestHash = this.hash(guestToken);
    const notices: CartNotice[] = [];

    await this.connection.transaction(async (session) => {
      notices.length = 0; // the callback may be retried
      const guest = await this.cartModel
        .findOne({ guestTokenHash: guestHash, expiresAt: { $gt: new Date() } })
        .session(session)
        .lean<LeanCart>()
        .exec();
      if (!guest) {
        return; // already merged (retry), expired, or never existed
      }
      const userCart = await this.getOrCreateUserCart(userId, session);

      const ids = [...userCart.items, ...guest.items].map((i) => i.variant);
      const variants = await this.variantModel
        .find({ _id: { $in: ids } }, { stock: 1 })
        .session(session)
        .lean<LeanVariant[]>()
        .exec();
      const stockOf = new Map(variants.map((v) => [v._id.toString(), v.stock]));

      const merged = new Map<string, CartItem>(
        userCart.items.map((i) => [i.variant.toString(), { ...i }]),
      );
      const guestNewestFirst = [...guest.items].sort(
        (a, b) => new Date(b.addedAt).getTime() - new Date(a.addedAt).getTime(),
      );
      for (const item of guestNewestFirst) {
        const key = item.variant.toString();
        const line = merged.get(key);
        if (!line) {
          merged.set(key, { ...item });
          continue;
        }
        const requested = line.quantity + item.quantity;
        const stock = stockOf.get(key) ?? 0;
        const cap = Math.min(
          CART_MAX_QUANTITY_PER_LINE,
          stock > 0 ? stock : requested,
        );
        line.quantity = Math.min(requested, cap);
        if (line.quantity < requested) {
          notices.push({
            code: CartNoticeCode.QuantityCappedOnMerge,
            variantId: key,
            requested,
            quantity: line.quantity,
          });
        }
      }

      let items = [...merged.values()];
      if (items.length > CART_MAX_LINES) {
        notices.push({
          code: CartNoticeCode.LinesDroppedOnMerge,
          dropped: items.length - CART_MAX_LINES,
        });
        items = items.slice(0, CART_MAX_LINES);
      }

      await this.cartModel
        .updateOne(
          { _id: userCart._id },
          { $set: { items, expiresAt: this.expiryFor({ user: true }) } },
          { session },
        )
        .exec();
      await this.cartModel.deleteOne({ _id: guest._id }, { session }).exec();
    });

    const view = await this.buildView(await this.findCart({ userId }));
    view.notices.unshift(...notices);
    return view;
  }

  // ================================================================ internals

  /**
   * Atomic "add": increase the existing line, or push a new one only if it
   * still isn't there. No read-modify-write in JavaScript, so two tabs adding
   * the same variant at once can't create two lines.
   */
  private async incrementOrPush(
    cartId: Types.ObjectId,
    variantId: Types.ObjectId,
    quantity: number,
    price: number,
    expiresAt: Date,
  ): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      // 1) The line exists (and stays within the per-line max): $inc it.
      const inc = await this.cartModel
        .updateOne(
          {
            _id: cartId,
            items: {
              $elemMatch: {
                variant: variantId,
                quantity: { $lte: CART_MAX_QUANTITY_PER_LINE - quantity },
              },
            },
          },
          {
            $inc: { 'items.$.quantity': quantity },
            $set: { 'items.$.priceAtAdd': price, expiresAt },
          },
        )
        .exec();
      if (inc.matchedCount > 0) {
        return;
      }

      // 2) No such line: push one, guarded so it can't be pushed twice
      //    ($ne) and the cart can't grow past the line limit.
      const push = await this.cartModel
        .updateOne(
          {
            _id: cartId,
            'items.variant': { $ne: variantId },
            [`items.${CART_MAX_LINES - 1}`]: { $exists: false },
          },
          {
            $push: {
              items: {
                variant: variantId,
                quantity,
                priceAtAdd: price,
                addedAt: new Date(),
              },
            },
            $set: { expiresAt },
          },
        )
        .exec();
      if (push.matchedCount > 0) {
        return;
      }

      // 3) Neither matched: over a limit, or another request pushed the line
      //    between our two updates (then the next loop's $inc will match).
      const current = await this.reload(cartId);
      const line = current?.items.find((i) => i.variant.equals(variantId));
      if (line && line.quantity + quantity > CART_MAX_QUANTITY_PER_LINE) {
        throw tooManyOfOne();
      }
      if (!line && (current?.items.length ?? 0) >= CART_MAX_LINES) {
        throw tooManyItems();
      }
    }
    throw new ConflictException('The cart is busy, please try again');
  }

  /** The cart for this owner, or null. Expired carts count as missing. */
  private async findCart(owner: CartOwner): Promise<LeanCart | null> {
    const notExpired = { expiresAt: { $gt: new Date() } };
    if (owner.userId) {
      return this.cartModel
        .findOne({ user: new Types.ObjectId(owner.userId), ...notExpired })
        .lean<LeanCart>()
        .exec();
    }
    if (owner.guestToken) {
      const cart = await this.cartModel
        .findOne({ guestTokenHash: this.hash(owner.guestToken), ...notExpired })
        .lean<LeanCart>()
        .exec();
      if (!cart) {
        // Unknown or expired token: the app should forget it.
        throw new NotFoundException('Cart not found');
      }
      return cart;
    }
    return null;
  }

  private async requireCart(owner: CartOwner): Promise<LeanCart> {
    const cart = await this.findCart(owner);
    if (!cart) {
      throw new NotFoundException('Cart not found');
    }
    return cart;
  }

  private async getOrCreateCart(
    owner: CartOwner,
  ): Promise<{ cart: LeanCart; newToken?: string }> {
    if (owner.userId) {
      return { cart: await this.getOrCreateUserCart(owner.userId) };
    }
    if (owner.guestToken) {
      return { cart: await this.requireCart(owner) };
    }
    // A new guest: random secret token, only its hash is stored.
    const token = randomBytes(32).toString('base64url');
    const created = await this.cartModel.create({
      user: null,
      guestTokenHash: this.hash(token),
      items: [],
      expiresAt: this.expiryFor({ user: false }),
    });
    return {
      cart: created.toObject() as unknown as LeanCart,
      newToken: token,
    };
  }

  /**
   * Atomic get-or-create with an upsert (not "find, then create if null",
   * which races). The partial unique index on `user` is the final guard: if
   * two first requests still collide, one gets E11000 and simply reads the
   * cart the other one created.
   */
  private async getOrCreateUserCart(
    userId: string,
    session?: ClientSession,
  ): Promise<LeanCart> {
    const user = new Types.ObjectId(userId);
    const now = new Date();
    const expiresAt = this.expiryFor({ user: true });

    // An expired cart may still exist until the TTL monitor runs: start it
    // over instead of reviving old items.
    await this.cartModel
      .updateOne(
        { user, expiresAt: { $lte: now } },
        { $set: { items: [], expiresAt } },
        { session },
      )
      .exec();

    const upsert = () =>
      this.cartModel
        .findOneAndUpdate(
          { user },
          {
            $setOnInsert: { user, guestTokenHash: null, items: [] },
            $set: { expiresAt },
          },
          { upsert: true, returnDocument: 'after', session },
        )
        .lean<LeanCart>()
        .exec();
    try {
      return await upsert();
    } catch (error) {
      if (!isDuplicateKey(error)) {
        throw error;
      }
      return await upsert();
    }
  }

  /** The variant can be bought right now, and what it costs. */
  private async loadPurchasable(
    variantId: Types.ObjectId,
  ): Promise<{ variant: LeanVariant; price: number }> {
    const variant = await this.variantModel
      .findById(variantId)
      .lean<LeanVariant>()
      .exec();
    const product = variant
      ? await this.productModel
          .findById(variant.product)
          .lean<LeanProduct>()
          .exec()
      : null;
    if (
      !variant ||
      !product ||
      !variant.isActive ||
      product.status !== ProductStatus.Published
    ) {
      throw refuse(CartRefusal.Unavailable, 'Product not available');
    }
    return { variant, price: this.priceOf(variant, product) };
  }

  private assertStock(variant: LeanVariant, quantity: number): void {
    if (quantity <= variant.stock) {
      return;
    }
    if (variant.stock <= 0) {
      throw refuse(CartRefusal.OutOfStock, 'Out of stock');
    }
    throw refuse(
      CartRefusal.NotEnoughStock,
      `Only ${variant.stock} left in stock`,
      { available: variant.stock },
    );
  }

  /**
   * Step 5: recompute everything from the catalog. Exactly 2 queries for any
   * number of items ($in), never one per item (N+1). The names of sizes and
   * colors come from Redis. Read-only.
   */
  private async buildView(
    cart: LeanCart | null,
    governorate?: Governorate,
  ): Promise<CartView> {
    const delivery = await this.delivery.rules(governorate);
    const { giftWrapPrice } = await this.settings.current();
    const view: CartView = {
      items: [],
      notices: [],
      subtotal: 0,
      itemCount: 0,
      shippingFee: 0,
      shippingVaries: false,
      total: 0,
      freeShippingThreshold: delivery.freeShippingThreshold,
      giftWrapPrice,
      currency: CART_CURRENCY,
      expiresAt: cart?.expiresAt ?? null,
    };
    if (!cart || cart.items.length === 0) {
      return view;
    }

    const variants = await this.variantModel
      .find({ _id: { $in: cart.items.map((i) => i.variant) } })
      .lean<LeanVariant[]>()
      .exec();
    const products = await this.productModel
      .find({ _id: { $in: variants.map((v) => v.product) } })
      .lean<LeanProduct[]>()
      .exec();
    const lists = await this.attributes.listsFor(variants);
    const variantById = new Map(variants.map((v) => [v._id.toString(), v]));
    const productById = new Map(products.map((p) => [p._id.toString(), p]));

    for (const item of cart.items) {
      const variantId = item.variant.toString();
      const variant = variantById.get(variantId);
      const product = variant
        ? productById.get(variant.product.toString())
        : undefined;
      const purchasable =
        !!variant &&
        !!product &&
        variant.isActive &&
        product.status === ProductStatus.Published;
      const unitPrice =
        variant && product ? this.priceOf(variant, product) : null;

      let status: CartLineStatus;
      if (!purchasable) {
        status = CartLineStatus.Unavailable;
        view.notices.push({ code: CartNoticeCode.ItemUnavailable, variantId });
      } else if (variant.stock <= 0) {
        status = CartLineStatus.OutOfStock;
        view.notices.push({ code: CartNoticeCode.OutOfStock, variantId });
      } else if (variant.stock < item.quantity) {
        status = CartLineStatus.InsufficientStock;
        view.notices.push({
          code: CartNoticeCode.QuantityExceedsStock,
          variantId,
          requested: item.quantity,
          available: variant.stock,
        });
      } else {
        status = CartLineStatus.Ok;
      }
      if (purchasable && unitPrice !== null && unitPrice !== item.priceAtAdd) {
        view.notices.push({
          code: CartNoticeCode.PriceChanged,
          variantId,
          oldPrice: item.priceAtAdd,
          newPrice: unitPrice,
        });
      }

      const lineTotal = (unitPrice ?? 0) * item.quantity;
      if (status === CartLineStatus.Ok) {
        view.subtotal += lineTotal;
        view.itemCount += item.quantity;
      }
      view.items.push({
        variantId,
        productId: product ? product._id.toString() : null,
        name: product?.name ?? null,
        nameAr: product?.nameAr ?? null,
        slug: product?.slug ?? null,
        sku: variant?.sku ?? null,
        options: (variant?.options as Record<string, string>) ?? {},
        size: shownSize(lists, variant?.sizeKey),
        color: shownColor(lists, variant?.colorKey),
        image: lineImage(variant, product).image,
        quantity: item.quantity,
        unitPrice,
        priceAtAdd: item.priceAtAdd,
        lineTotal,
        status,
        lastOnes:
          purchasable && variant.stock > 0 && variant.stock <= CART_LAST_ONES
            ? variant.stock
            : null,
      });
    }
    if (view.itemCount > 0) {
      const { shippingFee, total } = computeTotals(view.subtotal, 0, delivery);
      view.shippingFee = shippingFee;
      view.total = total;
      view.shippingVaries = delivery.varies && shippingFee > 0;
    }
    return view;
  }

  private priceOf(variant: LeanVariant, product: LeanProduct): number {
    return computeEffectivePrice(
      variant.price,
      effectiveDiscountFor(variant, product),
    );
  }

  private reload(cartId: Types.ObjectId): Promise<LeanCart | null> {
    return this.cartModel.findById(cartId).lean<LeanCart>().exec();
  }

  private parseVariantId(value: string): Types.ObjectId {
    if (!isValidObjectId(value)) {
      throw new NotFoundException('Item is not in the cart');
    }
    return new Types.ObjectId(value);
  }

  /** Sliding expiry: every change pushes the deadline forward. */
  private nextExpiry(cart: Pick<Cart, 'user'>): Date {
    return this.expiryFor({ user: cart.user != null });
  }

  private expiryFor({ user }: { user: boolean }): Date {
    return new Date(Date.now() + (user ? USER_CART_TTL_MS : GUEST_CART_TTL_MS));
  }

  private hash(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }
}
