import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import { Governorate } from '../../addresses/governorates';
import { integerMinorUnits } from '../../common/validators/money';
import { CouponType } from '../../coupons/schemas/coupon.schema';
import { STANDARD_RETURN_DAYS } from '../../delivery/return-days';
import { DiscountType } from '../../products/enums/discount-type.enum';
import { ProductVariant } from '../../products/schemas/product-variant.schema';
import { Product } from '../../products/schemas/product.schema';
import { User } from '../../users/schemas/user.schema';
import type { PaidWith } from '../../payments/payment-provider';
import { OrderPaymentStatus, OrderStatus, PaymentMethod } from '../order-state';

export type OrderDocument = HydratedDocument<Order>;

/** The size and color as the list called them on the day of buying. */
const PickedValueSchemaDef = {
  key: { type: String, required: true },
  name: { type: String, required: true },
  nameAr: { type: String, required: true },
};
export const PickedSizeSchema = new MongooseSchema(PickedValueSchemaDef, {
  _id: false,
});
const PickedColorSchema = new MongooseSchema(
  { ...PickedValueSchemaDef, hex: { type: String, default: null } },
  { _id: false },
);
export interface PickedValue {
  key: string;
  name: string;
  nameAr: string;
}

/**
 * An order is a HISTORICAL RECORD. Everything shown on it is COPIED
 * (snapshotted) at checkout, never re-read from the catalog: renaming or
 * repricing a product next month must not change old orders or invoices.
 * The ids are kept only for links and reports.
 */
@Schema({ _id: false })
export class OrderItem {
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: ProductVariant.name,
    required: true,
  })
  variant!: Types.ObjectId;

  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: Product.name,
    required: true,
  })
  product!: Types.ObjectId;

  @Prop({ required: true })
  name!: string;

  /** null: bought before products had one. Show `name` instead. */
  @Prop({ type: String, default: null })
  nameAr!: string | null;

  @Prop({ required: true })
  sku!: string;

  @Prop({ type: Object, default: {} })
  options!: Record<string, string>;

  /** null: the variant had none from the list (or an old order). */
  @Prop({ type: PickedSizeSchema, default: null })
  size!: PickedValue | null;

  @Prop({ type: PickedColorSchema, default: null })
  color!: (PickedValue & { hex: string | null }) | null;

  @Prop({ type: String, default: null })
  image!: string | null;

  /** The upload behind `image` (Phase 7). null for old products' URLs. */
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Upload', default: null })
  imageId!: Types.ObjectId | null;

  /** Price before discount, minor units. */
  @Prop({ required: true, min: 0, validate: integerMinorUnits })
  unitPrice!: number;

  @Prop({ type: String, enum: DiscountType, default: null })
  discountType!: DiscountType | null;

  @Prop({ type: Number, default: null, validate: integerMinorUnits })
  discountValue!: number | null;

  /** What the customer pays per unit, minor units. */
  @Prop({ required: true, min: 0, validate: integerMinorUnits })
  finalUnitPrice!: number;

  @Prop({ required: true, min: 1 })
  quantity!: number;

  @Prop({ required: true, min: 0, validate: integerMinorUnits })
  lineTotal!: number;
}
export const OrderItemSchema = SchemaFactory.createForClass(OrderItem);

/**
 * The coupon as it was at checkout (Phase 9). Editing or deactivating the
 * coupon later never changes this order.
 */
@Schema({ _id: false })
export class OrderCoupon {
  /** For cancel (gives the use back) and reports. */
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Coupon', required: true })
  coupon!: Types.ObjectId;

  @Prop({ required: true }) code!: string;

  @Prop({ type: String, enum: CouponType, required: true })
  type!: CouponType;

  @Prop({ required: true }) value!: number;

  /** What it took off this order, minor units. */
  @Prop({ required: true, min: 0, validate: integerMinorUnits })
  discount!: number;
}
export const OrderCouponSchema = SchemaFactory.createForClass(OrderCoupon);

/** Copy of the address at checkout: later edits to the address book don't matter. */
@Schema({ _id: false })
export class ShippingAddress {
  @Prop({ required: true }) fullName!: string;
  @Prop({ required: true }) phone!: string;
  @Prop({ type: String, enum: Governorate, required: true })
  governorate!: Governorate;
  @Prop({ required: true }) city!: string;
  @Prop({ required: true }) street!: string;
  @Prop() building?: string;
  @Prop() floor?: string;
  @Prop() apartment?: string;
  @Prop() landmark?: string;
}
export const ShippingAddressSchema =
  SchemaFactory.createForClass(ShippingAddress);

/** Who changed the status, when, and why. Support asks this on day one. */
@Schema({ _id: false })
export class StatusChange {
  @Prop({ type: String, enum: OrderStatus, default: null })
  from!: OrderStatus | null;

  @Prop({ type: String, enum: OrderStatus, required: true })
  to!: OrderStatus;

  @Prop({ type: Date, required: true })
  at!: Date;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: User.name, default: null })
  by!: Types.ObjectId | null;

  @Prop({ type: String, required: true })
  byRole!: string;

  @Prop({ type: String, default: null })
  reason!: string | null;
}
export const StatusChangeSchema = SchemaFactory.createForClass(StatusChange);

function hideInternals(
  _doc: unknown,
  ret: Record<string, unknown>,
): Record<string, unknown> {
  delete ret.idempotencyKey;
  delete ret.requestHash;
  // Whoever has it can open the order: only checkout hands it out, once.
  delete ret.accessToken;
  delete ret.returnsVersion;
  ret.returnDays ??= STANDARD_RETURN_DAYS;
  return ret;
}

@Schema({
  timestamps: true,
  collection: 'orders',
  toJSON: { virtuals: true, transform: hideInternals },
  toObject: { virtuals: true },
})
export class Order {
  /** Human-readable, e.g. ORD-2026-000123. */
  @Prop({ required: true, unique: true })
  orderNumber!: string;

  /** null: bought without an account (a guest). */
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: User.name, default: null })
  user!: Types.ObjectId | null;

  /** A guest's email, if she gave one. An account has its own. */
  @Prop({ type: String, default: null, lowercase: true, trim: true })
  guestEmail!: string | null;

  /**
   * The secret in a guest's link to her order: 32 random bytes. Kept as it is,
   * not hashed: what it opens is this same document, and our emails must be
   * able to repeat the link. Never in an answer, except checkout's.
   */
  @Prop({ type: String, select: false })
  accessToken?: string;

  /** Embedded: bounded (comes from a cart of <= 50 lines) and never changed. */
  @Prop({ type: [OrderItemSchema], required: true })
  items!: OrderItem[];

  @Prop({ type: ShippingAddressSchema, required: true })
  shippingAddress!: ShippingAddress;

  @Prop({ required: true, min: 0, validate: integerMinorUnits })
  subtotal!: number;

  /** Taken off the subtotal by the coupon (0 = no coupon). */
  @Prop({ default: 0, min: 0, validate: integerMinorUnits })
  couponDiscount!: number;

  @Prop({ type: OrderCouponSchema, default: null })
  coupon!: OrderCoupon | null;

  @Prop({ required: true, min: 0, validate: integerMinorUnits })
  shippingFee!: number;

  /** Wrapped as a gift: what she paid for that, and the words on the card. */
  @Prop({
    type: new MongooseSchema(
      {
        price: { type: Number, required: true, min: 0 },
        message: { type: String, default: null },
      },
      { _id: false },
    ),
    default: null,
  })
  giftWrap!: { price: number; message: string | null } | null;

  /** What we said on that day: 2 to 4 days. null: nothing. */
  @Prop({
    type: new MongooseSchema({ min: Number, max: Number }, { _id: false }),
    default: null,
  })
  deliveryDays!: { min: number; max: number } | null;

  /**
   * Days to exchange or return after it arrived, as on that day. null (old
   * orders): STANDARD_RETURN_DAYS.
   */
  @Prop({ type: Number, default: null, min: 1 })
  returnDays!: number | null;

  @Prop({ required: true, min: 0, validate: integerMinorUnits })
  total!: number;

  @Prop({ required: true, default: 'EGP' })
  currency!: string;

  @Prop({ type: String, enum: PaymentMethod, required: true })
  paymentMethod!: PaymentMethod;

  @Prop({ type: String, enum: OrderStatus, required: true })
  status!: OrderStatus;

  @Prop({
    type: String,
    enum: OrderPaymentStatus,
    default: OrderPaymentStatus.Unpaid,
  })
  paymentStatus!: OrderPaymentStatus;

  /** Card orders: unpaid after this, the stock is released. */
  @Prop({ type: Date, default: null })
  paymentDeadline!: Date | null;

  /**
   * She chose to pay later with a number (Fawry), and until when we wait.
   * It stays after she paid it: then we know that no card paid.
   */
  @Prop({
    type: new MongooseSchema(
      {
        reference: { type: String, required: true },
        payBy: { type: Date, required: true },
      },
      { _id: false },
    ),
    default: null,
  })
  voucher!: { reference: string; payBy: Date } | null;

  @Prop({ type: Date, default: null })
  paidAt!: Date | null;

  /** `paymentMethod: card` means "on the payment page". This: what paid. */
  @Prop({ type: String, enum: ['card', 'wallet'], default: null })
  paidWith!: PaidWith | null;

  @Prop({ type: [StatusChangeSchema], default: [] })
  statusHistory!: StatusChange[];

  /** Goes up with every request to return something: they take turns. */
  @Prop({ type: Number })
  returnsVersion?: number;

  /** Client-chosen key that makes POST /checkout safe to retry. */
  @Prop({ required: true })
  idempotencyKey!: string;

  /** SHA-256 of the request body: detects "same key, different request". */
  @Prop({ required: true })
  requestHash!: string;

  @Prop({ trim: true, maxlength: 500 })
  notes?: string;

  createdAt!: Date;
}

export const OrderSchema = SchemaFactory.createForClass(Order);

// The REAL idempotency guard: two identical requests racing can both pass
// the "already exists?" check, but only one insert can win.
OrderSchema.index(
  { user: 1, idempotencyKey: 1 },
  { unique: true, name: 'one_order_per_idempotency_key' },
);
OrderSchema.index({ user: 1, createdAt: -1 }); // "my orders"
// A guest's link.
OrderSchema.index(
  { accessToken: 1 },
  {
    unique: true,
    partialFilterExpression: { accessToken: { $type: 'string' } },
  },
);
// "How many orders wait for this mobile?" (limits against fake orders)
OrderSchema.index({ 'shippingAddress.phone': 1, createdAt: -1 });
OrderSchema.index({ status: 1, createdAt: -1 }); // admin lists
// Phase 7 cleanup: "does any order still show this upload?" Old orders keep
// showing their picture, even after the product changed or was deleted.
OrderSchema.index({ 'items.imageId': 1 });
// The deadline job: unpaid card orders past their deadline.
OrderSchema.index(
  { paymentDeadline: 1 },
  { partialFilterExpression: { status: OrderStatus.AwaitingPayment } },
);
