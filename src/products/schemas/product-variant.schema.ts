import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { DiscountSchema } from './discount.schema';
import { discountForApi, type Discount } from '../discount';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import { integerMinorUnits } from '../../common/validators/money';
import {
  ImageSetItemSchemaDef,
  type ImageSetItem,
} from '../../uploads/image-set';
import { Product } from './product.schema';

export type ProductVariantDocument = HydratedDocument<ProductVariant>;

@Schema({
  timestamps: true,
  collection: 'product_variants',
  // The API keeps discountType / discountValue (Phase 9, Step 5).
  toJSON: { virtuals: true, transform: discountForApi },
  toObject: { virtuals: true },
})
export class ProductVariant {
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: Product.name,
    required: true,
    index: true,
  })
  product!: Types.ObjectId;

  @Prop({ required: true, unique: true, trim: true, uppercase: true })
  sku!: string;

  @Prop({ trim: true })
  barcode?: string;

  @Prop({ type: Map, of: String, default: {} })
  options!: Map<string, string> | Record<string, string>;

  /**
   * The size and the color picked from the lists (attributes of a kind):
   * "6-9m", "blue". null: none, or a typed text that is not in the list.
   * Written only by pickOptions, together with `options`.
   */
  @Prop({ type: String, default: null })
  sizeKey!: string | null;

  @Prop({ type: String, default: null })
  colorKey!: string | null;

  /** Minor units (piasters). 15050 = 150.50 EGP. */
  @Prop({ required: true, min: 0, validate: integerMinorUnits })
  price!: number;

  @Prop({ min: 0, validate: integerMinorUnits })
  compareAtPrice?: number;

  @Prop({ required: true, min: 0, default: 0 })
  stock!: number;

  @Prop({ min: 0, default: 5 })
  lowStockThreshold!: number;

  @Prop({ default: true })
  isActive!: boolean;

  @Prop({ type: [String], default: [] })
  images!: string[];

  /** The uploads shown, in order (Phase 7). images and imageSet are copies. */
  @Prop({ type: [MongooseSchema.Types.ObjectId], ref: 'Upload', default: [] })
  imageIds!: Types.ObjectId[];

  @Prop({ type: [ImageSetItemSchemaDef], default: [] })
  imageSet!: ImageSetItem[];

  /**
   * The discount: { type, value } (percentage 1-100, or an amount in minor
   * units), or null. Read and written ONLY through src/products/discount.ts.
   * Until Phase 9 it was two fields, discountType and discountValue: the
   * API still shows them (toJSON).
   */
  @Prop({ type: DiscountSchema, default: null })
  discount?: Discount | null;
}

export const ProductVariantSchema =
  SchemaFactory.createForClass(ProductVariant);
/** Phase 7 cleanup: "does any variant still show this upload?" */
ProductVariantSchema.index({ imageIds: 1 });

/*
 * {product, price, stock, isActive} was removed in Phase 6, Step 9: every
 * variant query asks by product only, which {product} already serves.
 */
