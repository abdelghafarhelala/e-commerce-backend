import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import {
  PickedSizeSchema,
  type PickedValue,
} from '../../orders/schemas/order.schema';
import { ReviewFit } from '../review-fit';

export type ReviewDocument = HydratedDocument<Review>;

/** A buyer's review of a product (Phase 9, Step 2). */
@Schema({ timestamps: true, collection: 'reviews' })
export class Review {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Product', required: true })
  product!: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  user!: Types.ObjectId;

  @Prop({
    required: true,
    min: 1,
    max: 5,
    validate: { validator: Number.isInteger, message: 'rating must be 1 to 5' },
  })
  rating!: number;

  @Prop({ type: String, default: null, maxlength: 100 })
  title!: string | null;

  @Prop({ type: String, default: null, maxlength: 2000 })
  body!: string | null;

  /** null: not said (or a review from before the website's Step 14). */
  @Prop({
    type: String,
    enum: [...Object.values(ReviewFit), null],
    default: null,
  })
  fit!: ReviewFit | null;

  /** How tall the child is. It goes when the account is deleted. */
  @Prop({ type: Number, default: null, min: 40, max: 160 })
  heightCm!: number | null;

  /** The size she bought, copied from her order. null: we don't know which. */
  @Prop({ type: PickedSizeSchema, default: null })
  size!: PickedValue | null;

  /**
   * The name shown, copied when the review is written (a snapshot): the
   * list needs no lookup per review. "Deleted user" after an account is
   * deleted (Step 4).
   */
  @Prop({ required: true })
  authorName!: string;

  /** Hidden by an admin: not shown, not in the average. Reversible. */
  @Prop({ type: Date, default: null })
  hiddenAt!: Date | null;

  createdAt?: Date;
  updatedAt?: Date;
}

export const ReviewSchema = SchemaFactory.createForClass(Review);

// One review per user per product. The database refuses the second one,
// even when two requests arrive at the same moment.
ReviewSchema.index(
  { product: 1, user: 1 },
  { unique: true, name: 'one_review_per_product' },
);
// The public list: visible reviews of a product, newest first.
ReviewSchema.index({ product: 1, hiddenAt: 1, createdAt: -1, _id: -1 });
// The dashboard: every review, newest or oldest first.
ReviewSchema.index({ createdAt: -1, _id: -1 });
// "My reviews".
ReviewSchema.index({ user: 1, createdAt: -1, _id: -1 });
