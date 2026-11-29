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
}

export const ProductSchema = SchemaFactory.createForClass(Product);

ProductSchema.index({ category: 1, brand: 1, status: 1 });
ProductSchema.index({ name: 1 });
