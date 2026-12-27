import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import { integerMinorUnits } from '../../common/validators/money';
import { ProductVariant } from '../../products/schemas/product-variant.schema';
import { Product } from '../../products/schemas/product.schema';
import { ReturnShipping } from '../../shop-settings/schemas/shop-settings.schema';
import { User } from '../../users/schemas/user.schema';
import {
  RefundStatus,
  RefundVia,
  ReturnKind,
  ReturnReason,
  ReturnStatus,
} from './return-state';

export type ReturnRequestDocument = HydratedDocument<ReturnRequest>;

/** A piece as it was called that day, like the lines of an order. */
@Schema({ _id: false })
export class ReturnPiece {
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: ProductVariant.name,
    required: true,
  })
  variant!: Types.ObjectId;

  @Prop({ required: true }) sku!: string;
  @Prop({ type: Object, default: {} }) options!: Record<string, string>;
  /** { key, name, nameAr }, or null. */
  @Prop({ type: Object, default: null })
  size!: { key: string; name: string; nameAr: string } | null;
  @Prop({ type: Object, default: null })
  color!: {
    key: string;
    name: string;
    nameAr: string;
    hex: string | null;
  } | null;
}
export const ReturnPieceSchema = SchemaFactory.createForClass(ReturnPiece);

@Schema({ _id: false })
export class ReturnItem extends ReturnPiece {
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: Product.name,
    required: true,
  })
  product!: Types.ObjectId;
  @Prop({ required: true }) name!: string;
  @Prop({ type: String, default: null }) nameAr!: string | null;
  @Prop({ type: String, default: null }) image!: string | null;
}
export const ReturnItemSchema = SchemaFactory.createForClass(ReturnItem);

@Schema({ _id: false })
export class ReturnRefund {
  /** What we expect at first, exact from `received` on. 0: an exchange. */
  @Prop({ default: 0, min: 0, validate: integerMinorUnits })
  amount!: number;

  @Prop({ type: String, enum: RefundStatus, default: RefundStatus.None })
  status!: RefundStatus;

  @Prop({ type: String, enum: RefundVia, default: null })
  via!: RefundVia | null;

  /** The payment company's own id: its news about this refund carry it. */
  @Prop({ type: String, default: null })
  providerRefundId!: string | null;

  /** When we last asked the payment company. null: not now. */
  @Prop({ type: Date, default: null })
  askedAt!: Date | null;
}
export const ReturnRefundSchema = SchemaFactory.createForClass(ReturnRefund);

@Schema({ _id: false })
export class ReturnChange {
  @Prop({ type: String, enum: ReturnStatus, required: true })
  to!: ReturnStatus;
  @Prop({ type: Date, required: true }) at!: Date;
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: User.name, default: null })
  by!: Types.ObjectId | null;
  @Prop({ type: String, required: true }) byRole!: string;
}
export const ReturnChangeSchema = SchemaFactory.createForClass(ReturnChange);

/** She asks to exchange or return one line of an order that arrived. */
@Schema({
  timestamps: true,
  collection: 'returns',
  toJSON: { virtuals: true },
  toObject: { virtuals: true },
})
export class ReturnRequest {
  /** RET-2026-000123. */
  @Prop({ required: true, unique: true })
  returnNumber!: string;

  /** By name: the schema of an order imports nothing from here. */
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Order', required: true })
  order!: Types.ObjectId;
  @Prop({ required: true }) orderNumber!: string;

  /** Whom to call, as on the order. */
  @Prop({ required: true }) customerName!: string;
  @Prop({ required: true }) customerPhone!: string;

  @Prop({ type: String, enum: ReturnKind, required: true })
  kind!: ReturnKind;
  @Prop({ type: String, enum: ReturnReason, required: true })
  reason!: ReturnReason;
  @Prop({ type: String, default: null, maxlength: 500 })
  note!: string | null;

  @Prop({ type: ReturnItemSchema, required: true })
  item!: ReturnItem;
  @Prop({ required: true, min: 1 })
  quantity!: number;
  /** An exchange: what she gets instead. */
  @Prop({ type: ReturnPieceSchema, default: null })
  wanted!: ReturnPiece | null;

  /** As the rule was that day. Our mistake: always us. */
  @Prop({ type: String, enum: ReturnShipping, required: true })
  shippingPaidBy!: ReturnShipping;

  @Prop({ type: String, enum: ReturnStatus, default: ReturnStatus.Requested })
  status!: ReturnStatus;
  /** Why not. She reads it. */
  @Prop({ type: String, default: null })
  answer!: string | null;
  /** Did the old piece go back to the stock? null: it isn't here. */
  @Prop({ type: Boolean, default: null })
  restocked!: boolean | null;

  @Prop({ type: ReturnRefundSchema, default: () => ({}) })
  refund!: ReturnRefund;

  @Prop({ type: [ReturnChangeSchema], default: [] })
  history!: ReturnChange[];

  createdAt!: Date;
}

export const ReturnRequestSchema = SchemaFactory.createForClass(ReturnRequest);
ReturnRequestSchema.index({ order: 1 }); // the requests of one order
ReturnRequestSchema.index({ status: 1, createdAt: -1 }); // the dashboard's tabs
ReturnRequestSchema.index({ createdAt: -1 }); // and "all"
