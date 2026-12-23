import { DISCOUNT_PROJECTION } from './discount';
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { CacheService } from '../cache/cache.service';
import { ClientSession, Model, Types } from 'mongoose';
import {
  computeProductSummary,
  ProductSummary,
  sameSummary,
  StoredSummary,
  SummaryVariant,
} from './product-summary';
import { DiscountSource } from './pricing';
import {
  ProductVariant,
  ProductVariantDocument,
} from './schemas/product-variant.schema';
import { Product, ProductDocument } from './schemas/product.schema';

const VARIANT_FIELDS = {
  product: 1,
  price: 1,
  stock: 1,
  isActive: 1,
  sizeKey: 1,
  colorKey: 1,
  ...DISCOUNT_PROJECTION,
} as const;

const SUMMARY_FIELDS = {
  slug: 1,
  ...DISCOUNT_PROJECTION,
  minPrice: 1,
  maxPrice: 1,
  inStock: 1,
  hasDiscount: 1,
  choices: 1,
} as const;

type LeanSummaryVariant = SummaryVariant & { product: Types.ObjectId };
type LeanSummaryProduct = DiscountSource &
  StoredSummary & { _id: Types.ObjectId; slug: string };

const storedSummary = (product: LeanSummaryProduct): StoredSummary => ({
  minPrice: product.minPrice,
  maxPrice: product.maxPrice,
  inStock: product.inStock,
  hasDiscount: product.hasDiscount,
  choices: product.choices,
});

/** Same key as ProductsService (kept here to avoid a circular import). */
const pageKey = (slug: string) => `product:${slug}`;

/**
 * Keeps the variant summary on each product correct (Phase 6, Step 5).
 *
 * Rules (see docs/phase-6-performance.md):
 * 1. Every write path calls refresh(); nobody copies the logic.
 * 2. refresh() takes the caller's session: it runs in the SAME transaction
 *    as the change, so the product and its summary never disagree.
 * 3. Stock changes call it only when a variant crosses 0 (the only time
 *    inStock can change), so checkout stays cheap.
 * 4. The nightly check (checkAll) finds and fixes any summary we forgot.
 */
@Injectable()
export class ProductSummaryService {
  private readonly logger = new Logger(ProductSummaryService.name);

  constructor(
    @InjectModel(Product.name)
    private readonly productModel: Model<ProductDocument>,
    @InjectModel(ProductVariant.name)
    private readonly variantModel: Model<ProductVariantDocument>,
    private readonly cache: CacheService,
  ) {}

  /** Recomputes one product's summary from its variants and saves it. */
  async refresh(
    productId: Types.ObjectId | string,
    session: ClientSession | null = null,
  ): Promise<ProductSummary | null> {
    const product = await this.productModel
      .findById(productId, { ...DISCOUNT_PROJECTION, slug: 1 })
      .session(session)
      .lean<LeanSummaryProduct>()
      .exec();
    if (!product) {
      return null; // deleted in the same change: nothing to summarize
    }
    const variants = await this.variantModel
      .find({ product: product._id }, VARIANT_FIELDS)
      .session(session)
      .lean<LeanSummaryVariant[]>()
      .exec();
    const summary = computeProductSummary(product, variants);
    await this.productModel
      .updateOne(
        { _id: product._id },
        { $set: summary },
        { session: session ?? undefined },
      )
      .exec();
    // Every write that can change a product page comes through here, so
    // this is the one place that deletes the cached page (after the commit
    // when there is a transaction: see CacheService.invalidate).
    await this.cache.invalidate([pageKey(product.slug)], session);
    return summary;
  }

  /**
   * For stock changes: refresh only if the variant crossed 0 (sold out, or
   * back in stock). Anything else can't change the summary.
   */
  async afterStockChange(
    productId: Types.ObjectId | string,
    stockBefore: number,
    stockAfter: number,
    session: ClientSession | null = null,
  ): Promise<void> {
    if (stockBefore > 0 !== stockAfter > 0) {
      await this.refresh(productId, session);
    }
  }

  /**
   * The nightly check: recompute every summary in batches, log each one
   * that was wrong, and fix it. Also used by the one-time migration that
   * fills the fields for existing products.
   *
   * A wrong summary means a write path forgot to call refresh(): the log
   * line is the clue to find it.
   */
  async checkAll(
    options: { batchSize?: number; logDifferences?: boolean } = {},
  ): Promise<{ checked: number; fixed: number }> {
    const batchSize = options.batchSize ?? 1000;
    const logDifferences = options.logDifferences ?? true;
    let checked = 0;
    let fixed = 0;
    let lastId: Types.ObjectId | null = null;

    for (;;) {
      // Walk by _id (an index): each batch continues after the last one.
      const products: LeanSummaryProduct[] = await this.productModel
        .find(lastId ? { _id: { $gt: lastId } } : {}, SUMMARY_FIELDS)
        .sort({ _id: 1 })
        .limit(batchSize)
        .lean<LeanSummaryProduct[]>()
        .exec();
      if (!products.length) break;
      lastId = products[products.length - 1]._id;
      checked += products.length;
      const wrong = await this.fixBatch(products, null);
      fixed += wrong.length;
      if (logDifferences) {
        for (const { product, expected } of wrong) {
          this.logger.warn(
            `product ${product._id.toString()} summary was wrong: ` +
              `stored ${JSON.stringify(storedSummary(product))}, expected ${JSON.stringify(expected)}`,
          );
        }
      }
      await this.cache.invalidate(
        wrong.map(({ product }) => pageKey(product.slug)),
      );
    }
    return { checked, fixed };
  }

  /**
   * For a change of many variants at once (a new value in the list of sizes
   * is picked for every variant that had its text). In the caller's
   * transaction. The caller deletes the cached pages.
   */
  async refreshMany(
    productIds: Types.ObjectId[],
    session: ClientSession,
  ): Promise<void> {
    const BATCH = 1000;
    for (let i = 0; i < productIds.length; i += BATCH) {
      const products = await this.productModel
        .find({ _id: { $in: productIds.slice(i, i + BATCH) } }, SUMMARY_FIELDS)
        .session(session)
        .lean<LeanSummaryProduct[]>()
        .exec();
      await this.fixBatch(products, session);
    }
  }

  /** Saves the right summary on those that have a wrong one, and names them. */
  private async fixBatch(
    products: LeanSummaryProduct[],
    session: ClientSession | null,
  ) {
    // One query for the whole batch's variants ($in), not one per product.
    const variants = await this.variantModel
      .find({ product: { $in: products.map((p) => p._id) } }, VARIANT_FIELDS)
      .session(session)
      .lean<LeanSummaryVariant[]>()
      .exec();
    const byProduct = new Map<string, LeanSummaryVariant[]>();
    for (const v of variants) {
      const key = v.product.toString();
      byProduct.set(key, [...(byProduct.get(key) ?? []), v]);
    }
    const wrong = products
      .map((product) => ({
        product,
        expected: computeProductSummary(
          product,
          byProduct.get(product._id.toString()) ?? [],
        ),
      }))
      .filter(({ product, expected }) => !sameSummary(product, expected));
    if (wrong.length) {
      await this.productModel.bulkWrite(
        wrong.map(({ product, expected }) => ({
          updateOne: {
            filter: { _id: product._id },
            update: { $set: expected },
          },
        })),
        { ordered: false, session: session ?? undefined },
      );
    }
    return wrong;
  }
}
