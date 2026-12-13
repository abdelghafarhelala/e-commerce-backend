import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import { integerMinorUnits } from '../../common/validators/money';
import { ProductVariant } from '../../products/schemas/product-variant.schema';
import { User } from '../../users/schemas/user.schema';

export type CartDocument = HydratedDocument<Cart>;

/**
 * One line of a cart. Only ids and quantities are trusted; names and prices
 * are always re-read from the catalog. `priceAtAdd` exists only to tell the
 * shopper "the price changed since you added this".
 */
@Schema({ _id: false })
export class CartItem {
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: ProductVariant.name,
    required: true,
  })
  variant!: Types.ObjectId;

  @Prop({
    required: true,
    min: 1,
    validate: {
      validator: Number.isInteger,
      message: 'quantity must be an integer',
    },
  })
  quantity!: number;

  /** Effective price (minor units) when the line was last changed. */
  @Prop({ required: true, min: 0, validate: integerMinorUnits })
  priceAtAdd!: number;

  @Prop({ type: Date, default: () => new Date() })
  addedAt!: Date;
}

export const CartItemSchema = SchemaFactory.createForClass(CartItem);

/**
 * Items are EMBEDDED: a cart is small and bounded (max 50 lines), always read
 * with its items, and one document = one atomic update. When the cart is
 * deleted (TTL), its items go with it.
 */
@Schema({ timestamps: true, collection: 'carts' })
export class Cart {
  /** Set for a logged-in user's cart; null for a guest cart. */
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: User.name, default: null })
  user!: Types.ObjectId | null;

  /** SHA-256 of the guest cart token (guest carts only). Never the token. */
  @Prop({ type: String, default: null, select: false })
  guestTokenHash!: string | null;

  @Prop({ type: [CartItemSchema], default: [] })
  items!: CartItem[];

  /** Sliding expiry: pushed forward on every change. MongoDB deletes after. */
  @Prop({ type: Date, required: true })
  expiresAt!: Date;
}

export const CartSchema = SchemaFactory.createForClass(Cart);

// One cart per user. A plain unique index would allow only ONE guest cart in
// the whole collection (every guest cart has user: null, and null is a value
// in a unique index). A partial index only covers carts with a real user.
CartSchema.index(
  { user: 1 },
  { unique: true, partialFilterExpression: { user: { $type: 'objectId' } } },
);
CartSchema.index(
  { guestTokenHash: 1 },
  {
    unique: true,
    partialFilterExpression: { guestTokenHash: { $type: 'string' } },
  },
);
// TTL: MongoDB's background monitor (~every 60s) deletes expired carts.
CartSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
// "Which carts contain this variant?" (e.g. price-drop emails later).
CartSchema.index({ 'items.variant': 1 });
