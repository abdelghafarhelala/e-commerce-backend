import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

export type WishlistItemDocument = HydratedDocument<WishlistItem>;

/**
 * One saved product (Phase 9, Step 3). Per PRODUCT, not per variant
 * (decision 4): the shopper picks size and color later.
 */
@Schema({
  timestamps: { createdAt: true, updatedAt: false },
  collection: 'wishlist_items',
})
export class WishlistItem {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  user!: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Product', required: true })
  product!: Types.ObjectId;

  createdAt?: Date;
}

export const WishlistItemSchema = SchemaFactory.createForClass(WishlistItem);

// The pair is unique: one user saves a product once; many users can save
// it; one user can save many products. The database refuses a duplicate,
// even from two requests at the same moment.
WishlistItemSchema.index(
  { user: 1, product: 1 },
  { unique: true, name: 'one_per_user_product' },
);
// "My wishlist", newest first, cursor pages.
WishlistItemSchema.index({ user: 1, createdAt: -1, _id: -1 });
