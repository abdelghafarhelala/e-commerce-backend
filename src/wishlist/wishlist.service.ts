import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { ApiException } from '../common/errors/api-exception';
import {
  cursorFilter,
  decodeCursor,
  NEWEST_FIRST,
  toCursorPage,
  type CursorPage,
} from '../common/pagination/cursor';
import { ProductStatus } from '../products/enums/product-status.enum';
import { Product, ProductDocument } from '../products/schemas/product.schema';
import type { WishlistQueryDto } from './wishlist.controller';
import {
  WishlistItem,
  WishlistItemDocument,
} from './schemas/wishlist-item.schema';

/**
 * Without a cap, a script could save 100,000 products and every list
 * request would get slow. (A soft cap: two adds at the very same moment
 * can both pass at 199. That's harmless here, unlike coupon uses.)
 */
export const WISHLIST_MAX_ITEMS = 200;

const isDuplicateKey = (error: unknown) =>
  (error as { code?: number } | null)?.code === 11000;

type LeanItem = WishlistItem & { _id: Types.ObjectId; createdAt: Date };
type LeanProduct = Pick<
  Product,
  'name' | 'nameAr' | 'slug' | 'coverImage' | 'minPrice' | 'inStock' | 'status'
> & { _id: Types.ObjectId };

@Injectable()
export class WishlistService {
  constructor(
    @InjectModel(WishlistItem.name)
    private readonly itemModel: Model<WishlistItemDocument>,
    @InjectModel(Product.name)
    private readonly productModel: Model<ProductDocument>,
  ) {}

  /**
   * PUT = "make sure it's in the list". Doing it twice is the same as once
   * (idempotent), so a double tap in the app is harmless: the duplicate key
   * error is caught and turned into "already there".
   */
  async add(userId: string, productId: string) {
    const product = await this.findPublished(productId);
    const user = new Types.ObjectId(userId);
    if (await this.itemModel.exists({ user, product: product._id })) {
      return { productId: String(product._id), saved: true };
    }
    const count = await this.itemModel.countDocuments({ user });
    if (count >= WISHLIST_MAX_ITEMS) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        'WISHLIST_FULL',
        `Your wishlist can hold ${WISHLIST_MAX_ITEMS} products. Remove some first.`,
        { max: WISHLIST_MAX_ITEMS },
      );
    }
    try {
      await this.itemModel.create({ user, product: product._id });
    } catch (error) {
      if (!isDuplicateKey(error)) throw error; // a parallel add won: fine
    }
    return { productId: String(product._id), saved: true };
  }

  /** Removing something that isn't there is fine too. */
  async remove(userId: string, productId: string) {
    if (Types.ObjectId.isValid(productId)) {
      await this.itemModel.deleteOne({
        user: new Types.ObjectId(userId),
        product: new Types.ObjectId(productId),
      });
    }
    return { productId, saved: false };
  }

  /**
   * Newest first. TWO database questions, whatever the page size: the rows,
   * then ONE find with $in for all their products (no N+1).
   */
  async list(
    userId: string,
    query: WishlistQueryDto,
  ): Promise<CursorPage<Record<string, unknown>>> {
    const limit = query.limit ?? 20;
    const filter: Record<string, unknown> = {
      user: new Types.ObjectId(userId),
    };
    if (query.after)
      Object.assign(filter, cursorFilter(decodeCursor(query.after)));
    const rows = await this.itemModel
      .find(filter)
      .sort(NEWEST_FIRST)
      .limit(limit + 1)
      .lean<LeanItem[]>()
      .exec();
    const page = toCursorPage(rows, limit);

    const products = await this.productModel
      .find(
        { _id: { $in: page.data.map((r) => r.product) } },
        {
          name: 1,
          nameAr: 1,
          slug: 1,
          coverImage: 1,
          minPrice: 1,
          inStock: 1,
          status: 1,
        },
      )
      .lean<LeanProduct[]>()
      .exec();
    const byId = new Map(products.map((p) => [String(p._id), p]));

    return {
      ...page,
      data: page.data.map((row) => {
        const p = byId.get(String(row.product));
        // Archived (or gone): it stays in the list, greyed out, instead of
        // disappearing without explanation.
        return {
          productId: String(row.product),
          addedAt: row.createdAt,
          name: p?.name ?? null,
          nameAr: p?.nameAr ?? null,
          slug: p?.slug ?? null,
          coverImage: p?.coverImage ?? null,
          price: p?.minPrice ?? null,
          inStock: p?.inStock ?? false,
          available: p?.status === ProductStatus.Published,
        };
      }),
    };
  }

  private async findPublished(productId: string) {
    const product = Types.ObjectId.isValid(productId)
      ? await this.productModel
          .findOne(
            {
              _id: new Types.ObjectId(productId),
              status: ProductStatus.Published,
            },
            { _id: 1 },
          )
          .lean<{ _id: Types.ObjectId }>()
          .exec()
      : null;
    if (!product) {
      throw new NotFoundException('Product not found');
    }
    return product;
  }
}
