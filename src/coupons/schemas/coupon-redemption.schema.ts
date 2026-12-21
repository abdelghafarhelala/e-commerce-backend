import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

export type CouponRedemptionDocument = HydratedDocument<CouponRedemption>;

/**
 * One row per order that used a coupon, written in the checkout's
 * transaction, removed in the cancel's transaction.
 */
@Schema({
  timestamps: { createdAt: true, updatedAt: false },
  collection: 'coupon_redemptions',
})
export class CouponRedemption {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Coupon', required: true })
  coupon!: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  user!: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Order', required: true })
  order!: Types.ObjectId;

  /** A copy of the coupon's perUserLimit === 1, for the partial index below. */
  @Prop({ required: true })
  oncePerUser!: boolean;
}

export const CouponRedemptionSchema =
  SchemaFactory.createForClass(CouponRedemption);

// "Once per customer", guaranteed by the DATABASE: a unique compound index on
// { coupon, user }. It is PARTIAL: it only covers rows of "once" coupons, so
// a coupon without a per-customer limit can be used again by the same person.
// Two parallel checkouts by the same user: one insert wins, the other gets
// E11000, whatever the timing.
CouponRedemptionSchema.index(
  { coupon: 1, user: 1 },
  {
    unique: true,
    partialFilterExpression: { oncePerUser: true },
    name: 'once_per_user',
  },
);
// Cancelling an order finds its row.
CouponRedemptionSchema.index({ order: 1 });
