import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { DiscountSchema } from './discount.schema';
import { discountForApi, type Discount } from '../discount';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import { integerMinorUnits } from '../../common/validators/money';
import { DiscountType } from '../enums/discount-type.enum';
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

  @Prop({
    type: String,
    enum: DiscountType,
    default: null,
  })
  discountType?: DiscountType | null;

  /** Percentage (1-100) or amount in minor units. */
  @Prop({ type: Number, default: null, validate: integerMinorUnits })
  discountValue?: number | null;

  /**
   * The new shape (Phase 9, Step 5): { type, value } or null. Read and
   * written ONLY through src/products/discount.ts.
   *
   * NO default here, on purpose: Mongoose applies defaults when it READS a
   * document, so `default: null` made every old document look like "no
   * discount" and hid its discountType/discountValue (full price charged).
   * Missing must stay missing until the migration fills it.
   */
  @Prop({ type: DiscountSchema })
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
