import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import { Category } from '../../categories/schemas/category.schema';
import { integerMinorUnits } from '../../common/validators/money';
import { DiscountType } from '../enums/discount-type.enum';
import { ProductStatus } from '../enums/product-status.enum';

export type ProductDocument = HydratedDocument<Product>;

@Schema({
  timestamps: true,
  collection: 'products',
  toJSON: { virtuals: true },
  toObject: { virtuals: true },
})
export class Product {
  @Prop({ required: true, trim: true })
  name!: string;

  @Prop({
    required: true,
    unique: true,
    lowercase: true,
    trim: true,
  })
  slug!: string;

  @Prop({ trim: true })
  description?: string;

  @Prop({ trim: true })
  coverImage?: string;

  @Prop({ type: [String], default: [] })
  images!: string[];

  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: Category.name,
    required: true,
    index: true,
  })
  category!: Types.ObjectId;

  @Prop({ trim: true, index: true })
  brand?: string;

  @Prop({
    type: String,
    enum: ProductStatus,
    default: ProductStatus.Draft,
    index: true,
  })
  status!: ProductStatus;

  @Prop({
    type: String,
    enum: DiscountType,
    default: null,
  })
  discountType?: DiscountType | null;

  /** Percentage (1-100) or amount in minor units. */
  @Prop({ type: Number, default: null, validate: integerMinorUnits })
  discountValue?: number | null;

  // ---- Variant summary (Phase 6, Step 5). A COPY of the variants, kept by
  // ProductSummaryService only: never set these anywhere else.

  /** Cheapest active variant, after discount ("from" price). */
  @Prop({ type: Number, default: null })
  minPrice?: number | null;

  /** Most expensive active variant, after discount. */
  @Prop({ type: Number, default: null })
  maxPrice?: number | null;

  /** At least one active variant has stock. */
  @Prop({ type: Boolean, default: false })
  inStock!: boolean;

  /** The product or an active variant has a discount. */
  @Prop({ type: Boolean, default: false })
  hasDiscount!: boolean;
}

export const ProductSchema = SchemaFactory.createForClass(Product);

/**
 * Storefront lists: "published, maybe in category X, newest first".
 * Field order follows ESR (Equality, Sort, Range): the equality fields
 * (status, category) first, then the sort field (createdAt). Inside one
 * status + category, the entries are already in date order, so MongoDB
 * reads the first 20 and stops: no in-memory SORT.
 * _id breaks ties between products created in the same millisecond
 * (cursor pagination, Step 4, needs a strict order).
 * Guarded by test/query-plans.e2e-spec.ts.
 */
ProductSchema.index({ status: 1, category: 1, createdAt: -1, _id: -1 });
ProductSchema.index({ status: 1, createdAt: -1, _id: -1 });
/**
 * Admin list: every status, newest first. There is no equality field, so
 * the sort field comes first. Without it, the admin list read and sorted
 * all products (a COLLSCAN + SORT of 100,000 documents).
 */
ProductSchema.index({ createdAt: -1, _id: -1 });

ProductSchema.index({ category: 1, brand: 1, status: 1 });
ProductSchema.index({ name: 1 });
