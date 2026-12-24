import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

export type StockAlertDocument = HydratedDocument<StockAlert>;

/** Half a year: after that, the child wears another size. */
const KEPT_SECONDS = 180 * 24 * 60 * 60;

/**
 * "Tell me when it's back": one email address waiting for one size and color.
 * Deleted as soon as its email is on the way.
 */
@Schema({
  timestamps: { createdAt: true, updatedAt: false },
  collection: 'stock_alerts',
})
export class StockAlert {
  @Prop({ type: MongooseSchema.Types.ObjectId, required: true })
  variant!: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, required: true })
  product!: Types.ObjectId;

  /** Lowercase. */
  @Prop({ required: true })
  email!: string;
}

export const StockAlertSchema = SchemaFactory.createForClass(StockAlert);
/** Asking twice is asking once. */
StockAlertSchema.index({ variant: 1, email: 1 }, { unique: true });
/** "How many does this address wait for?", and deleting an account. */
StockAlertSchema.index({ email: 1 });
/** "Who waits for this product?" (dashboard) */
StockAlertSchema.index({ product: 1 });
StockAlertSchema.index({ createdAt: 1 }, { expireAfterSeconds: KEPT_SECONDS });
