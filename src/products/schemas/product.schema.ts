import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { DiscountSchema } from './discount.schema';
import { discountForApi, type Discount } from '../discount';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import { Category } from '../../categories/schemas/category.schema';
import { ProductGender, Season } from '../enums/audience.enum';
import { ProductStatus } from '../enums/product-status.enum';
import type { ProductChoice } from '../product-summary';
import {
  type ImageColor,
  ImageSetItemSchemaDef,
  type ImageSetItem,
} from '../../uploads/image-set';

export type ProductDocument = HydratedDocument<Product>;

@Schema({
  timestamps: true,
  collection: 'products',
  // The API keeps discountType / discountValue (Phase 9, Step 5).
  toJSON: { virtuals: true, transform: discountForApi },
  toObject: { virtuals: true },
})
export class Product {
  @Prop({ required: true, trim: true })
  name!: string;

  /** null: made before there were two names. Show `name` instead. */
  @Prop({ type: String, trim: true, default: null })
  nameAr!: string | null;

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
  descriptionAr?: string;

  @Prop({ trim: true })
  coverImage?: string;

  @Prop({ type: [String], default: [] })
  images!: string[];

  /**
   * The uploads shown, in order; the first is the cover (Phase 7, Step 5).
   * The source of truth. coverImage, images and imageSet are COPIES made
   * from it on every save: an image key never changes, so a copy can't go
   * stale (only the public address can, in Phase 11, with a migration).
   */
  @Prop({ type: [MongooseSchema.Types.ObjectId], ref: 'Upload', default: [] })
  imageIds!: Types.ObjectId[];

  /** Every size of every image, same order as imageIds. */
  @Prop({ type: [ImageSetItemSchemaDef], default: [] })
  imageSet!: ImageSetItem[];

  /**
   * Which photos belong to a color of the list. A photo that is not here
   * shows every color. The API also says it on each item of imageSet.
   */
  @Prop({
    type: [
      {
        imageId: { type: MongooseSchema.Types.ObjectId, required: true },
        colorKey: { type: String, required: true },
        _id: false,
      },
    ],
    default: [],
  })
  imageColors!: ImageColor[];

  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: Category.name,
    required: true,
  })
  category!: Types.ObjectId;

  @Prop({ trim: true })
  brand?: string;

  @Prop({
    type: String,
    enum: ProductStatus,
    default: ProductStatus.Draft,
  })
  status!: ProductStatus;

  /** null: not said (every product made before the website). */
  @Prop({ type: String, enum: ProductGender, default: null })
  gender!: ProductGender | null;

  @Prop({ type: String, enum: Season, default: null })
  season!: Season | null;

  /**
   * "Complete the set": what goes well with it, picked by the staff, in their
   * order. One of them may be gone or hidden by now: the shop skips it.
   */
  @Prop({ type: [MongooseSchema.Types.ObjectId], default: [] })
  goesWith!: Types.ObjectId[];

  /**
   * The discount: { type, value } (percentage 1-100, or an amount in minor
   * units), or null. Read and written ONLY through src/products/discount.ts.
   * Until Phase 9 it was two fields, discountType and discountValue: the
   * API still shows them (toJSON).
   */
  @Prop({ type: DiscountSchema, default: null })
  discount?: Discount | null;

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

  /**
   * Every size and color that can be picked, for the website's filters
   * (Step 2). Not loaded unless asked for: the API shows `variants`, which
   * say the same and more.
   */
  @Prop({
    type: [
      {
        sizeKey: { type: String, default: null },
        colorKey: { type: String, default: null },
        inStock: { type: Boolean, required: true },
        _id: false,
      },
    ],
    default: [],
    select: false,
  })
  choices!: ProductChoice[];

  /**
   * Both names in one clean form for search (Phase 6, Step 6): lowercase, no
   * Arabic vowel marks, one alef... English first. Set by productSearchTexts
   * on create / rename: never set it anywhere else.
   */
  @Prop({ type: String, default: '' })
  searchText!: string;

  /**
   * The Arabic name alone, in the same clean form. Suggestions look for names
   * that BEGIN with what was typed, and searchText begins with the English one.
   */
  @Prop({ type: String, default: null })
  searchTextAr!: string | null;

  /**
   * The brand in the same clean form (Phase 6 follow-up), so the brand
   * filter is an exact match an index can find, instead of an "ignore
   * case" $regex that reads every product. Set from brand on create /
   * update: never set it anywhere else. null = no brand.
   */
  @Prop({ type: String, default: null })
  brandKey!: string | null;

  // ---- Ratings (Phase 9, Step 2). A COPY of the visible reviews, changed
  // only by ReviewsService with $inc, in the same transaction as the review.
  // A sum and a count (not an average): $inc never rounds, works in any
  // order, and the average is ratingSum / ratingCount when shown.

  @Prop({ type: Number, default: 0, min: 0 })
  ratingSum!: number;

  @Prop({ type: Number, default: 0, min: 0 })
  ratingCount!: number;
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
/** Admin list filtered by category (any status), newest first. */
ProductSchema.index({ category: 1, createdAt: -1, _id: -1 });

/**
 * Search (Phase 6, Step 6). A text index splits searchText into words and
 * finds products containing them. default_language 'none': no English
 * word stemming ("mugs" != "mug"), because stemming rules would mangle
 * Arabic words. MongoDB allows ONE text index per collection.
 */
ProductSchema.index(
  { searchText: 'text' },
  { name: 'product_search_text', default_language: 'none' },
);
/**
 * Search as you type ("blue mu" -> "Blue Mug"): an anchored, case-sensitive
 * prefix ^... on the already-lowercase searchText is a RANGE in this sorted
 * index. Published first (equality), then searchText (sort + range).
 */
ProductSchema.index({ status: 1, searchText: 1 });
/** The same, for what was typed in Arabic. */
ProductSchema.index({ status: 1, searchTextAr: 1 });
/**
 * Brand filter, newest first (ESR: status and brandKey equal, then the
 * sort). The admin list (any status) uses it too: it asks for
 * status $in [all three], and MongoDB merges three sorted runs.
 */
ProductSchema.index({ status: 1, brandKey: 1, createdAt: -1, _id: -1 });
/**
 * Size and age filters, newest first (website, Step 2). When few products
 * match, the date index above reads the whole shop to find them; this one
 * reads that size only. Measured with 100,000 products (docs/11-performance.md),
 * which is also why color, gender, season and price have none.
 */
ProductSchema.index({
  status: 1,
  'choices.sizeKey': 1,
  createdAt: -1,
  _id: -1,
});
/**
 * "Cheapest first", and read from its other end "most expensive first"
 * (website). Without it, MongoDB sorted every published product for each
 * page: 89 ms instead of 3 with 100,000 products.
 */
ProductSchema.index({ status: 1, minPrice: 1, _id: -1 });
/**
 * Phase 7 cleanup: "does any product still show this upload?" A multikey
 * index (one entry per image id). Used by the nightly job only, but it
 * must never read 100,000 products to answer.
 */
ProductSchema.index({ imageIds: 1 });

/*
 * Removed in Phase 6, Step 9 (unused in the load test, no query needs them;
 * every index slows every save): {status}, {category}, {brand}, {name},
 * {category, brand, status}. Each one's job is done by an index above that
 * starts with the same field. Migration: migrate:drop-unused-indexes.
 * The full list is pinned by test/query-plans.e2e-spec.ts.
 */
