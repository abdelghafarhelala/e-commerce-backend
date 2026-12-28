import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import { integerMinorUnits } from '../../common/validators/money';
import type { ProviderName, Voucher } from '../payment-provider';
import { PaymentStatus } from '../payment-state';

export type PaymentDocument = HydratedDocument<Payment>;

/**
 * One payment ATTEMPT for an order. Separate collection (not embedded):
 * an order can have several attempts, and webhooks look attempts up by
 * the provider's reference.
 */
@Schema({
  timestamps: true,
  collection: 'payments',
  toJSON: {
    virtuals: true,
    transform: (_doc, ret: Record<string, unknown>) => {
      delete ret.idempotencyKey;
      delete ret.askAgainAt;
      delete ret.hintedAt;
      return ret;
    },
  },
  toObject: { virtuals: true },
})
export class Payment {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Order', required: true })
  order!: Types.ObjectId;

  @Prop({ required: true })
  orderNumber!: string;

  // xpay: only old payments have it (we left XPay in December 2026).
  @Prop({ type: String, enum: ['fake', 'paymob', 'xpay'], required: true })
  provider!: ProviderName | 'xpay';

  /** The provider's id for this payment session. */
  @Prop({ required: true })
  providerRef!: string;

  /** Known once the customer actually paid (needed for refunds). */
  @Prop({ type: String, default: null })
  providerTransactionId!: string | null;

  /** Copied from order.total: what the provider must confirm. */
  @Prop({ required: true, min: 0, validate: integerMinorUnits })
  amount!: number;

  @Prop({ required: true })
  currency!: string;

  @Prop({
    type: String,
    enum: PaymentStatus,
    default: PaymentStatus.Created,
  })
  status!: PaymentStatus;

  @Prop({ required: true })
  checkoutUrl!: string;

  /** When the provider last told us something about this attempt. */
  @Prop({ type: Date, default: null })
  lastEventAt!: Date | null;

  /** She pays later with this number (Fawry). */
  @Prop({
    type: new MongooseSchema(
      {
        reference: { type: String, required: true },
        expiresAt: { type: Date, default: null },
      },
      { _id: false },
    ),
    default: null,
  })
  voucher!: Voucher | null;

  /** Reconciliation asks the provider again after this. null: any time. */
  @Prop({ type: Date, default: null })
  askAgainAt!: Date | null;

  /** When unproven news last made us ask the provider. */
  @Prop({ type: Date, default: null })
  hintedAt!: Date | null;

  /** Ours: the same key never creates a second attempt (or session). */
  @Prop({ required: true })
  idempotencyKey!: string;
}

export const PaymentSchema = SchemaFactory.createForClass(Payment);
PaymentSchema.index({ provider: 1, providerRef: 1 }, { unique: true });
PaymentSchema.index({ order: 1, idempotencyKey: 1 }, { unique: true });
PaymentSchema.index({ status: 1, createdAt: 1 }); // reconciliation scans
// Refund webhooks that only carry the provider's transaction id.
PaymentSchema.index(
  { provider: 1, providerTransactionId: 1 },
  { partialFilterExpression: { providerTransactionId: { $type: 'string' } } },
);
