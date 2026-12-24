import {
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { AuditService } from '../audit/audit.service';
import { CacheService } from '../cache/cache.service';
import { ApiException } from '../common/errors/api-exception';
import {
  cursorFilter,
  decodeCursor,
  NEWEST_FIRST,
  toCursorPage,
  type CursorPage,
} from '../common/pagination/cursor';
import { OrderStatus } from '../orders/order-state';
import {
  Order,
  OrderDocument,
  type OrderItem,
} from '../orders/schemas/order.schema';
import { ProductStatus } from '../products/enums/product-status.enum';
import { productPageCacheKey } from '../products/products.service';
import { Product, ProductDocument } from '../products/schemas/product.schema';
import { User, UserDocument } from '../users/schemas/user.schema';
import {
  REVIEW_SORT,
  reviewFilter,
  type ReviewStatusCounts,
  reviewStatusPipeline,
  type ReviewTotals,
  reviewTotalsPipeline,
} from './admin-review-list';
import {
  AdminReviewQueryDto,
  CreateReviewDto,
  MyReviewsQueryDto,
  ProductReviewQueryDto,
  ReviewListQueryDto,
  ReviewSort,
  UpdateReviewDto,
} from './dto/review.dto';
import { ReviewFit, shortName } from './review-fit';
import { Review, ReviewDocument } from './schemas/review.schema';

type LeanReview = Review & { _id: Types.ObjectId };

const isDuplicateKey = (error: unknown) =>
  (error as { code?: number } | null)?.code === 11000;

const BATCH = 1000;

/** null: she bought more than one size, and we don't know which she means. */
function boughtSize(
  items: OrderItem[],
  product: Types.ObjectId,
  variantId?: string,
) {
  const mine = items.filter((item) => item.product.equals(product));
  const meant = mine.find(({ variant }) => String(variant) === variantId);
  if (meant) return meant.size ?? null;
  const keys = new Set(mine.map(({ size }) => size?.key));
  return keys.size === 1 ? (mine[0].size ?? null) : null;
}

/**
 * Reviews (Phase 9, Step 2). The product keeps a COPY of its visible
 * reviews: ratingSum and ratingCount. Every change to a review changes the
 * copy with $inc, in the SAME transaction. The nightly repairRatings() is
 * the safety net for the copies that drift anyway.
 *
 * Every change starts with ONE atomic update of the review that returns the
 * review as it was BEFORE: the $inc is computed from that, so two changes at
 * the same moment can't both use the same old value.
 */
@Injectable()
export class ReviewsService {
  private readonly logger = new Logger(ReviewsService.name);

  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(Review.name)
    private readonly reviewModel: Model<ReviewDocument>,
    @InjectModel(Product.name)
    private readonly productModel: Model<ProductDocument>,
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    private readonly audit: AuditService,
    private readonly cache: CacheService,
  ) {}

  // ================================================================ shopper

  async create(userId: string, productId: string, dto: CreateReviewDto) {
    const product = await this.findReviewableProduct(productId);
    const user = new Types.ObjectId(userId);

    // Only buyers: an order of theirs with this product, DELIVERED (decision 3).
    const orders = await this.orderModel
      .find(
        {
          user,
          status: OrderStatus.Delivered,
          'items.product': product._id,
        },
        { items: 1 },
      )
      .lean()
      .exec();
    if (orders.length === 0) {
      throw new ApiException(
        HttpStatus.FORBIDDEN,
        'NOT_A_BUYER',
        'Only customers who received this product can review it',
      );
    }
    const author = await this.userModel
      .findById(user, { name: 1 })
      .lean()
      .exec();

    try {
      const review = await this.connection.transaction(async (session) => {
        const [created] = await this.reviewModel.create(
          [
            {
              product: product._id,
              user,
              rating: dto.rating,
              title: dto.title ?? null,
              body: dto.body ?? null,
              fit: dto.fit ?? null,
              heightCm: dto.heightCm ?? null,
              size: boughtSize(
                orders.flatMap(({ items }) => items),
                product._id,
                dto.variantId,
              ),
              authorName: author?.name ?? 'Customer',
            },
          ],
          { session },
        );
        await this.changeCopy(product._id, dto.rating, 1, session);
        return created;
      });
      await this.forgetPage(product.slug);
      return this.toView(review.toObject());
    } catch (error) {
      if (isDuplicateKey(error)) {
        throw new ApiException(
          HttpStatus.CONFLICT,
          'ALREADY_REVIEWED',
          'You have already reviewed this product. Edit your review instead.',
        );
      }
      throw error;
    }
  }

  async update(userId: string, id: string, dto: UpdateReviewDto) {
    const after = await this.connection.transaction(async (session) => {
      // The owner is IN the filter: someone else's review is a 404.
      const before = await this.reviewModel
        .findOneAndUpdate(
          { _id: this.objectId(id), user: new Types.ObjectId(userId) },
          { $set: dto },
          { returnDocument: 'before', session },
        )
        .lean<LeanReview>()
        .exec();
      if (!before) throw this.notFound();
      if (!before.hiddenAt && dto.rating !== undefined) {
        await this.changeCopy(
          before.product,
          dto.rating - before.rating,
          0,
          session,
        );
      }
      return { ...before, ...dto, updatedAt: new Date() };
    });
    await this.forgetPageOf(after.product);
    return this.toView(after);
  }

  /** The author deletes: really deleted (they own it). */
  async remove(userId: string, id: string) {
    const removed = await this.connection.transaction(async (session) => {
      const before = await this.reviewModel
        .findOneAndDelete(
          { _id: this.objectId(id), user: new Types.ObjectId(userId) },
          { session },
        )
        .lean<LeanReview>()
        .exec();
      if (!before) throw this.notFound();
      if (!before.hiddenAt) {
        await this.changeCopy(before.product, -before.rating, -1, session);
      }
      return before;
    });
    await this.forgetPageOf(removed.product);
    return { id: String(removed._id) };
  }

  async listMine(
    userId: string,
    query: MyReviewsQueryDto,
  ): Promise<CursorPage<Record<string, unknown>>> {
    const filter: Record<string, unknown> = {
      user: new Types.ObjectId(userId),
    };
    if (query.products) {
      filter.product = {
        $in: query.products.map((id) => new Types.ObjectId(id)),
      };
    }
    return this.page(filter, query, (r) => ({
      ...this.toView(r),
      product: String(r.product),
      hidden: r.hiddenAt !== null,
    }));
  }

  /** GET /store/products/:slug/reviews: public, visible reviews only. */
  async listForProduct(
    slug: string,
    query: ProductReviewQueryDto,
  ): Promise<CursorPage<Record<string, unknown>>> {
    const filter: Record<string, unknown> = {
      product: await this.idOfShown(slug),
      hiddenAt: null,
    };
    if (query.rating) filter.rating = query.rating;
    return this.page(filter, query, (r) => ({
      ...this.toView(r),
      authorName: shortName(r.authorName),
    }));
  }

  /** How many gave each number of stars, and how the size was. */
  async summaryForProduct(slug: string) {
    const product = await this.idOfShown(slug);
    const groups = await this.reviewModel
      .aggregate<{
        _id: { rating: number; fit: ReviewFit | null };
        count: number;
      }>([
        { $match: { product, hiddenAt: null } },
        {
          $group: {
            _id: { rating: '$rating', fit: { $ifNull: ['$fit', null] } },
            count: { $sum: 1 },
          },
        },
      ])
      .exec();
    const stars: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    const fit = {
      [ReviewFit.Small]: 0,
      [ReviewFit.AsExpected]: 0,
      [ReviewFit.Big]: 0,
    };
    let count = 0;
    let sum = 0;
    for (const { _id, count: many } of groups) {
      stars[_id.rating] += many;
      if (_id.fit) fit[_id.fit] += many;
      count += many;
      sum += _id.rating * many;
    }
    return {
      count,
      average: count ? Math.round((sum / count) * 10) / 10 : null,
      stars,
      fit,
    };
  }

  // ================================================================== admin

  /** Every review of every product, the hidden ones too. */
  async adminList(query: AdminReviewQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const filter = reviewFilter(query);
    const [rows, total] = await Promise.all([
      this.reviewModel
        .find(filter)
        .sort(REVIEW_SORT[query.sort ?? ReviewSort.Newest])
        .skip((page - 1) * limit)
        .limit(limit)
        .lean<LeanReview[]>()
        .exec(),
      this.reviewModel.countDocuments(filter).exec(),
    ]);
    return {
      data: await this.toAdminViews(rows),
      page,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  async adminFind(id: string) {
    const review = await this.reviewModel
      .findById(this.objectId(id))
      .lean<LeanReview>()
      .exec();
    if (!review) throw this.notFound();
    const [view] = await this.toAdminViews([review]);
    return view;
  }

  /** The numbers on the tabs: they follow every filter except the status. */
  async adminStatusCounts(
    query: AdminReviewQueryDto,
  ): Promise<ReviewStatusCounts> {
    const [found] = await this.reviewModel
      .aggregate<{ total: number; hidden: number }>(reviewStatusPipeline(query))
      .exec();
    const { total, hidden } = found ?? { total: 0, hidden: 0 };
    return { total, shown: total - hidden, hidden };
  }

  /** About every review: the list's filters don't change them. */
  async adminTotals(): Promise<ReviewTotals> {
    const [found] = await this.reviewModel
      .aggregate<ReviewTotals>(reviewTotalsPipeline())
      .exec();
    if (!found) return { total: 0, average: null, low: 0, hidden: 0 };
    const { average } = found;
    return {
      ...found,
      average: average === null ? null : Math.round(average * 10) / 10,
    };
  }

  /** With the product's name and photo: one query for the whole page. */
  private async toAdminViews(reviews: LeanReview[]) {
    const products = await this.productModel
      .find(
        { _id: { $in: reviews.map((r) => r.product) } },
        { name: 1, imageSet: 1 },
      )
      .lean()
      .exec();
    const byId = new Map(products.map((p) => [String(p._id), p]));
    return reviews.map((r) => {
      const product = byId.get(String(r.product));
      return {
        ...this.toView(r),
        hidden: r.hiddenAt !== null,
        product: product
          ? {
              id: String(product._id),
              name: product.name,
              image: product.imageSet?.[0]?.small ?? null,
            }
          : null,
      };
    });
  }

  /** Hidden: not shown, not counted. Hiding twice changes nothing. */
  hide(id: string) {
    return this.setHidden(id, true);
  }

  unhide(id: string) {
    return this.setHidden(id, false);
  }

  private async setHidden(id: string, hide: boolean) {
    const _id = this.objectId(id);
    const result = await this.connection.transaction(async (session) => {
      // Only a review in the OTHER state matches: of two admins at once,
      // one changes it, the other changes nothing (no double $inc).
      const before = await this.reviewModel
        .findOneAndUpdate(
          { _id, hiddenAt: hide ? null : { $ne: null } },
          { $set: { hiddenAt: hide ? new Date() : null } },
          { returnDocument: 'before', session },
        )
        .lean<LeanReview>()
        .exec();
      if (!before) return null;
      await this.changeCopy(
        before.product,
        hide ? -before.rating : before.rating,
        hide ? -1 : 1,
        session,
      );
      await this.audit.record(
        {
          action: hide ? 'review.hide' : 'review.unhide',
          target: { kind: 'review', id: _id },
          changes: { hidden: { from: !hide, to: hide } },
        },
        session,
      );
      return before;
    });
    const review = await this.reviewModel
      .findById(_id)
      .lean<LeanReview>()
      .exec();
    if (!review) throw this.notFound();
    if (result) await this.forgetPageOf(review.product);
    return { ...this.toView(review), hidden: review.hiddenAt !== null };
  }

  // ================================================================= repair

  /**
   * The nightly safety net (job "repair-ratings"): recompute every product's
   * ratingSum / ratingCount from its visible reviews, fix the wrong ones,
   * log how many. 0 fixed is the normal result; anything else means some
   * write forgot (or failed) to update the copy: that's the alarm.
   */
  async repairRatings(): Promise<{ checked: number; fixed: number }> {
    // 1. The truth, from the reviews: one aggregation.
    const truth = new Map<string, { sum: number; count: number }>();
    const grouped = await this.reviewModel
      .aggregate<{ _id: Types.ObjectId; sum: number; count: number }>([
        { $match: { hiddenAt: null } },
        {
          $group: {
            _id: '$product',
            sum: { $sum: '$rating' },
            count: { $sum: 1 },
          },
        },
      ])
      .exec();
    for (const g of grouped)
      truth.set(String(g._id), { sum: g.sum, count: g.count });

    // 2. Every product, in batches by _id, compared with the truth.
    let checked = 0;
    let fixed = 0;
    let lastId: Types.ObjectId | null = null;
    for (;;) {
      const batch: {
        _id: Types.ObjectId;
        ratingSum?: number;
        ratingCount?: number;
      }[] = await this.productModel
        .find(lastId ? { _id: { $gt: lastId } } : {}, {
          ratingSum: 1,
          ratingCount: 1,
        })
        .sort({ _id: 1 })
        .limit(BATCH)
        .lean<
          { _id: Types.ObjectId; ratingSum?: number; ratingCount?: number }[]
        >()
        .exec();
      if (!batch.length) break;
      lastId = batch[batch.length - 1]._id;
      checked += batch.length;

      const writes = batch.flatMap((p) => {
        const want = truth.get(String(p._id)) ?? { sum: 0, count: 0 };
        // A product from before Phase 9 has no fields yet: that's 0 and 0.
        if (
          (p.ratingSum ?? 0) === want.sum &&
          (p.ratingCount ?? 0) === want.count
        ) {
          return [];
        }
        this.logger.warn(
          `product ${String(p._id)}: rating copy was ${p.ratingSum ?? 0}/${p.ratingCount ?? 0}, reviews say ${want.sum}/${want.count}`,
        );
        return [
          {
            updateOne: {
              filter: { _id: p._id },
              update: {
                $set: { ratingSum: want.sum, ratingCount: want.count },
              },
            },
          },
        ];
      });
      if (writes.length) {
        await this.productModel.bulkWrite(writes, { ordered: false });
        fixed += writes.length;
      }
    }
    if (fixed) {
      // Product pages may show the wrong rating: forget them all (rare).
      await this.cache.invalidatePrefix(productPageCacheKey(''));
    }
    return { checked, fixed };
  }

  // ================================================================ helpers

  private changeCopy(
    productId: Types.ObjectId,
    sumDelta: number,
    countDelta: number,
    session: ClientSession,
  ) {
    if (!sumDelta && !countDelta) return Promise.resolve();
    return this.productModel
      .updateOne(
        { _id: productId },
        { $inc: { ratingSum: sumDelta, ratingCount: countDelta } },
        { session },
      )
      .exec();
  }

  /** Of a product that shoppers can see. */
  private async idOfShown(slug: string): Promise<Types.ObjectId> {
    const product = await this.productModel
      .findOne(
        { slug: slug.trim().toLowerCase(), status: ProductStatus.Published },
        { _id: 1 },
      )
      .lean()
      .exec();
    if (!product) {
      throw new NotFoundException(`Product ${slug} not found`);
    }
    return product._id;
  }

  private async findReviewableProduct(productId: string) {
    const product = Types.ObjectId.isValid(productId)
      ? await this.productModel
          .findOne(
            {
              _id: new Types.ObjectId(productId),
              status: ProductStatus.Published,
            },
            { slug: 1 },
          )
          .lean<{ _id: Types.ObjectId; slug: string }>()
          .exec()
      : null;
    if (!product) {
      throw new NotFoundException('Product not found');
    }
    return product;
  }

  /** The cached product page must show the new rating (after the commit). */
  private forgetPage(slug: string) {
    return this.cache.invalidate([productPageCacheKey(slug)]);
  }

  private async forgetPageOf(productId: Types.ObjectId) {
    const p = await this.productModel
      .findById(productId, { slug: 1 })
      .lean()
      .exec();
    if (p) await this.forgetPage(p.slug);
  }

  private async page(
    filter: Record<string, unknown>,
    query: ReviewListQueryDto,
    view: (r: LeanReview) => Record<string, unknown>,
  ): Promise<CursorPage<Record<string, unknown>>> {
    const limit = query.limit ?? 20;
    if (query.after)
      Object.assign(filter, cursorFilter(decodeCursor(query.after)));
    const rows = await this.reviewModel
      .find(filter)
      .sort(NEWEST_FIRST)
      .limit(limit + 1)
      .lean<LeanReview[]>()
      .exec();
    const page = toCursorPage(rows, limit);
    return { ...page, data: page.data.map(view) };
  }

  private objectId(id: string): Types.ObjectId {
    if (!Types.ObjectId.isValid(id)) throw this.notFound();
    return new Types.ObjectId(id);
  }

  private notFound() {
    return new NotFoundException('Review not found');
  }

  /** What anyone may see of a review: no user id, no hidden date. */
  private toView(r: LeanReview) {
    return {
      id: String(r._id),
      rating: r.rating,
      title: r.title,
      body: r.body,
      // Reviews from before have none of these three.
      fit: r.fit ?? null,
      heightCm: r.heightCm ?? null,
      size: r.size ?? null,
      authorName: r.authorName,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  }
}
