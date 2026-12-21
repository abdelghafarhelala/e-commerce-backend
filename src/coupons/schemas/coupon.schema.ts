import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { integerMinorUnits } from '../../common/validators/money';

export enum CouponType {
  /** `value` is a percent: 25 = 25 % off. */
  Percent = 'percent',
  /** `value` is money in minor units: 5000 = 50.00 EGP off. */
  Fixed = 'fixed',
}

export type CouponDocument = HydratedDocument<Coupon>;

/**
 * A code the shopper types at checkout (Phase 9, Step 1).
 * Never deleted (orders keep a snapshot, redemptions keep the counts
 * honest): an admin deactivates it instead.
 */
@Schema({ timestamps: true, collection: 'coupons', toJSON: { virtuals: true } })
export class Coupon {
  /** Stored in upper case (CouponsService.normalizeCode). Unique. */
  @Prop({ required: true, unique: true, trim: true, uppercase: true })
  code!: string;

  @Prop({ type: String, enum: CouponType, required: true })
  type!: CouponType;

  @Prop({ required: true, min: 0, validate: integerMinorUnits })
  value!: number;

  /** Only for carts of at least this much (after product discounts). */
  @Prop({ default: 0, min: 0, validate: integerMinorUnits })
  minSubtotal!: number;

  /** A percent coupon never takes off more than this. null = no cap. */
  @Prop({ type: Number, default: null, min: 0, validate: integerMinorUnits })
  maxDiscount!: number | null;

  /** Total uses for everybody. null = no limit. */
  @Prop({ type: Number, default: null, min: 1 })
  maxUses!: number | null;

  /**
   * Uses so far. Only ever changed by ONE conditional $inc at checkout
   * (and -1 when an order is cancelled): never read, checked, then written.
   */
  @Prop({ default: 0, min: 0 })
  usedCount!: number;

  /** 1 = once per customer (a unique index enforces it). null = no limit. */
  @Prop({ type: Number, default: null, enum: [1, null] })
  perUserLimit!: 1 | null;

  @Prop({ type: Date, default: null })
  startsAt!: Date | null;

  @Prop({ type: Date, default: null })
  endsAt!: Date | null;

  @Prop({ default: true })
  isActive!: boolean;

  createdAt?: Date;
}

export const CouponSchema = SchemaFactory.createForClass(Coupon);
// The admin list, newest first, with cursor paging.
CouponSchema.index({ createdAt: -1, _id: -1 });
