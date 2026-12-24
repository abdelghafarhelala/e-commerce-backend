import {
  BadRequestException,
  ConflictException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  PRODUCT_LINK_FIELDS,
  refuseImageLinks,
  throwIfImageLinks,
  VARIANT_LINK_FIELDS,
} from '../uploads/image-links';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { changesBetween } from '../audit/audit-changes';
import { AuditService } from '../audit/audit.service';
import {
  ClientSession,
  Connection,
  isValidObjectId,
  Model,
  Types,
} from 'mongoose';
import {
  Category,
  CategoryDocument,
} from '../categories/schemas/category.schema';
import {
  cursorFilter,
  CursorPage,
  decodeCursor,
  NEWEST_FIRST,
  toCursorPage,
} from '../common/pagination/cursor';
import { CacheService } from '../cache/cache.service';
import { AttributesService } from '../attributes/attributes.service';
import {
  type OptionLists,
  shownColor,
  shownSize,
} from '../attributes/option-lists';
import { discountFields, discountOf } from './discount';
import { photoColors, withColors } from './photo-colors';
import { pickOptions } from './variant-options';
import { ApiException } from '../common/errors/api-exception';
import {
  brandKeyOf,
  normalizeSearchText,
  productSearchTexts,
} from '../common/text/search-text';
import { AdjustInventoryDto } from './dto/adjust-inventory.dto';
import { CreateProductDto } from './dto/create-product.dto';
import { CreateVariantDto } from './dto/create-variant.dto';
import {
  productIdsPipeline,
  ProductSort,
  type ProductTotals,
  productTotalsPipeline,
} from './admin-product-list';
import { AdminProductQueryDto } from './dto/admin-product-query.dto';
import { buildProductMatch } from './product-match';
import { StoreFiltersService, type StoreQuery } from './store-filters.service';
import {
  decodePriceCursor,
  encodePriceCursor,
  PRICE_ORDER,
  type PriceCursor,
  pricedAfter,
  type PriceSort,
  StoreSort,
  UNPRICED_ORDER,
  unpricedAfter,
} from './store-sort';
import { UpdateProductDto } from './dto/update-product.dto';
import { UpdateVariantDto } from './dto/update-variant.dto';
import { DiscountType } from './enums/discount-type.enum';
import { InventoryMovementType } from './enums/inventory-movement-type.enum';
import { ProductStatus } from './enums/product-status.enum';
import {
  InventoryMovement,
  InventoryMovementDocument,
} from './schemas/inventory-movement.schema';
import {
  ProductVariant,
  ProductVariantDocument,
} from './schemas/product-variant.schema';
import { Product, ProductDocument } from './schemas/product.schema';
import { ProductSummaryService } from './product-summary.service';
import { ImageAttachmentsService } from '../uploads/image-attachments.service';
import type { ImageSetItem } from '../uploads/image-set';
import {
  computeEffectivePrice,
  DiscountSource,
  effectiveDiscountFor,
} from './pricing';

/** The cache key of a storefront product page (Phase 6, Step 8). */
export function productPageCacheKey(slug: string): string {
  return `product:${slug}`;
}

/** Storefront list query: the store's filters, plus paging. */
export type StorefrontListQuery = StoreQuery & {
  page?: number;
  limit?: number;
  after?: string;
  sort?: StoreSort;
};

const OLDEST_FIRST = { createdAt: 1, _id: 1 } as const;

/** One size that is running low, for the dashboard's first screen. */
export interface LowSize {
  id: string;
  sku: string;
  options: Record<string, string>;
  stock: number;
  product: { id: string; name: string; image: string | null };
}

@Injectable()
export class ProductsService {
  constructor(
    @InjectConnection()
    private readonly connection: Connection,
    @InjectModel(Product.name)
    private readonly productModel: Model<ProductDocument>,
    @InjectModel(ProductVariant.name)
    private readonly variantModel: Model<ProductVariantDocument>,
    @InjectModel(InventoryMovement.name)
    private readonly movementModel: Model<InventoryMovementDocument>,
    @InjectModel(Category.name)
    private readonly categoryModel: Model<CategoryDocument>,
    private readonly summaries: ProductSummaryService,
    private readonly cache: CacheService,
    private readonly attachments: ImageAttachmentsService,
    private readonly audit: AuditService,
    private readonly attributes: AttributesService,
    private readonly storeFilters: StoreFiltersService,
  ) {}

  /**
   * Phase 7, Step 5: claims the images for a product, and gives the fields
   * to save. The first image is the cover; `images` keeps its old meaning
   * (the OTHER images), so old app versions show the same thing as before.
   */
  private async productImages(
    productId: Types.ObjectId,
    imageIds: string[],
    session: ClientSession,
  ) {
    const now = await this.productModel
      .findById(productId, { imageIds: 1 }, { session })
      .lean();
    const imageSet = await this.attachments.replace(
      'product',
      productId,
      imageIds,
      session,
      now?.imageIds ?? [],
    );
    return {
      imageIds: imageIds.map((id) => new Types.ObjectId(id)),
      imageSet,
      coverImage: imageSet[0]?.medium ?? null,
      images: imageSet.slice(1).map((image) => image.medium),
    };
  }

  /** Same for a variant: no cover, `images` are all of them (600 px). */
  private async variantImages(
    variantId: Types.ObjectId,
    imageIds: string[],
    session: ClientSession,
  ) {
    const now = await this.variantModel
      .findById(variantId, { imageIds: 1 }, { session })
      .lean();
    const imageSet: ImageSetItem[] = await this.attachments.replace(
      'variant',
      variantId,
      imageIds,
      session,
      now?.imageIds ?? [],
    );
    return {
      imageIds: imageIds.map((id) => new Types.ObjectId(id)),
      imageSet,
      images: imageSet.map((image) => image.medium),
    };
  }

  /** Step 8: links in the product or any of its variants → 400 USE_IMAGE_IDS. */
  private refuseProductLinks(dto: CreateProductDto | UpdateProductDto) {
    const variants: object[] =
      'variants' in dto && Array.isArray(dto.variants) ? dto.variants : [];
    throwIfImageLinks([
      ...refuseImageLinks(dto, PRODUCT_LINK_FIELDS),
      ...variants.flatMap((v, i) =>
        refuseImageLinks(v, VARIANT_LINK_FIELDS, `variants.${i}.`),
      ),
    ]);
  }

  async create(
    dto: CreateProductDto,
    createdBy?: string,
  ): Promise<Record<string, unknown>> {
    this.refuseProductLinks(dto);
    await this.ensureCategoryExists(dto.category);
    this.assertDiscountPair(dto.discountType, dto.discountValue, 'product');
    await this.assertSet(dto.goesWith);

    const hasVariants = Boolean(dto.variants?.length);
    if (!hasVariants && dto.price === undefined) {
      throw new BadRequestException(
        'price is required when variants are omitted',
      );
    }

    if (dto.variants?.length) {
      for (const variant of dto.variants) {
        this.assertDiscountPair(
          variant.discountType,
          variant.discountValue,
          'variant',
        );
        this.assertVariantDiscountVsPrice(variant);
      }
    }

    const slug = dto.slug?.trim().toLowerCase() || this.slugify(dto.name);

    const variantInputs: CreateVariantDto[] = hasVariants
      ? dto.variants!
      : [
          {
            options: {},
            price: dto.price!,
            stock: dto.stock ?? 0,
          },
        ];

    const lists = await this.attributes.lists();
    const picked = variantInputs.map((input) => ({
      ...input,
      ...pickOptions(input, lists),
    }));

    try {
      // All-or-nothing: product + every variant + their initial-stock
      // movements. If any write fails (e.g. duplicate SKU on variant 2),
      // MongoDB rolls back everything written so far. No orphan product.
      const { product, variants } = await this.connection.transaction(
        async (session) => {
          // The id first: the images are claimed for it before it's saved.
          const productId = new Types.ObjectId();
          const images = dto.imageIds
            ? await this.productImages(productId, dto.imageIds, session)
            : { coverImage: dto.coverImage, images: dto.images ?? [] };
          const [product] = await this.productModel.create(
            [
              {
                _id: productId,
                name: dto.name,
                nameAr: dto.nameAr ?? null,
                ...productSearchTexts(dto.name, dto.nameAr),
                slug,
                description: dto.description,
                descriptionAr: dto.descriptionAr,
                ...images,
                imageColors: photoColors(
                  dto.imageIds ?? [],
                  dto.imageColors,
                  [],
                  lists,
                ),
                category: dto.category,
                brand: dto.brand,
                brandKey: brandKeyOf(dto.brand),
                status: dto.status ?? ProductStatus.Draft,
                gender: dto.gender ?? null,
                season: dto.season ?? null,
                goesWith: dto.goesWith ?? [],
                ...discountFields(dto.discountType, dto.discountValue),
              },
            ],
            { session },
          );

          // Sequential on purpose: no Promise.all inside one session.
          const variants: ProductVariantDocument[] = [];
          for (const input of picked) {
            variants.push(
              await this.createVariantDoc(
                product._id,
                slug,
                input,
                createdBy,
                session,
              ),
            );
          }
          // Same transaction: the product never exists without its summary.
          await this.summaries.refresh(product._id, session);
          await this.audit.record(
            {
              action: 'product.create',
              target: { kind: 'product', id: product._id },
              changes: {
                name: product.name,
                slug,
                status: product.status,
                variants: variants.map((v) => ({
                  sku: v.sku,
                  price: v.price,
                  stock: v.stock,
                })),
              },
            },
            session,
          );
          return { product, variants };
        },
      );

      const populated = await this.productModel
        .findById(product._id)
        .populate('category')
        .exec();
      return await this.withVariants(populated ?? product, variants);
    } catch (error) {
      this.throwIfDuplicate(error);
      throw error;
    }
  }

  /** `search`: 'typing' also finds words that are not finished yet. */
  async findAll(
    query: AdminProductQueryDto,
    search: 'words' | 'typing' = 'words',
  ): Promise<{
    data: Record<string, unknown>[];
    page: number;
    totalPages: number;
  }> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 10;
    const productMatch = buildProductMatch(query, search);
    const { sort = ProductSort.Newest, stock } = query;
    const byDate = sort === ProductSort.Newest || sort === ProductSort.Oldest;
    if (stock || !byDate) {
      return this.findByStockOrPrice({
        match: productMatch,
        sort,
        stock,
        page,
        limit,
      });
    }
    return this.findPage(productMatch, sort, page, limit);
  }

  /** One numbered page by date, and a count of every match. */
  private async findPage(
    match: Record<string, unknown>,
    sort: ProductSort.Newest | ProductSort.Oldest,
    page: number,
    limit: number,
  ) {
    const [products, total] = await Promise.all([
      this.productModel
        .find(match)
        .populate('category')
        // The same index, read from its other end.
        .sort(sort === ProductSort.Oldest ? OLDEST_FIRST : NEWEST_FIRST)
        .skip((page - 1) * limit)
        .limit(limit)
        .exec(),
      this.productModel.countDocuments(match).exec(),
    ]);
    const data = await this.attachVariants(products);
    return { data, page, totalPages: Math.ceil(total / limit) || 1 };
  }

  /** The slower way (see admin-product-list.ts): ids first, then products. */
  private async findByStockOrPrice({
    page,
    limit,
    ...rest
  }: Pick<
    Parameters<typeof productIdsPipeline>[0],
    'match' | 'sort' | 'stock' | 'limit'
  > & { page: number }) {
    const [found] = await this.productModel.aggregate<{
      page: { _id: Types.ObjectId }[];
      count: { total: number }[];
    }>(
      productIdsPipeline({
        ...rest,
        sizesCollection: this.variantModel.collection.name,
        skip: (page - 1) * limit,
        limit,
      }),
    );
    const ids = found.page.map(({ _id }) => _id.toString());
    const products = await this.productModel
      .find({ _id: { $in: ids } })
      .populate('category')
      .exec();
    // $in answers in its own order: put them back in ours.
    products.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
    const total = found.count[0]?.total ?? 0;
    return {
      data: await this.attachVariants(products),
      page,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  /** The numbers above the dashboard's product list. */
  async totals(): Promise<ProductTotals> {
    const [totals] = await this.productModel.aggregate<ProductTotals>(
      productTotalsPipeline(this.variantModel.collection.name),
    );
    return (
      totals ?? {
        total: 0,
        inStock: 0,
        lowStock: 0,
        inventoryValue: 0,
        highestPrice: 0,
      }
    );
  }

  /**
   * Published sizes that will soon be sold out, the lowest first. (Sold out
   * ones are not "running low" any more, as in the product list's filter.)
   */
  async lowSizes(limit: number): Promise<LowSize[]> {
    const rows = await this.variantModel
      .aggregate<Omit<LowSize, 'id'> & { _id: Types.ObjectId }>([
        {
          $match: {
            isActive: { $ne: false },
            stock: { $gt: 0 },
            $expr: { $lte: ['$stock', { $ifNull: ['$lowStockThreshold', 5] }] },
          },
        },
        { $sort: { stock: 1, _id: 1 } },
        {
          $lookup: {
            from: this.productModel.collection.name,
            localField: 'product',
            foreignField: '_id',
            pipeline: [
              { $match: { status: ProductStatus.Published } },
              {
                $project: {
                  _id: 0,
                  id: { $toString: '$_id' },
                  name: 1,
                  image: { $ifNull: [{ $first: '$imageSet.small' }, null] },
                },
              },
            ],
            as: 'product',
          },
        },
        { $unwind: '$product' }, // drafts and archived ones have none
        { $limit: limit },
        { $project: { sku: 1, options: 1, stock: 1, product: 1 } },
      ])
      .exec();
    return rows.map(({ _id, ...size }) => ({ id: String(_id), ...size }));
  }

  /**
   * Storefront list: ALWAYS published products, only active variants, no
   * admin-only fields. The status is forced here, never taken from the query.
   *
   * Two answer shapes (Phase 6, Step 4):
   * - `?page=N`: the old shape { data, page, totalPages }, for old app
   *   versions. Costs a count of every matching product.
   * - otherwise (first request, or `?after=<cursor>`): { data, nextCursor,
   *   hasMore }. No count, and a far page costs the same as page 2.
   *
   * `sort` by price works with cursors only: no old app asks for it.
   */
  async findPublished(
    query: StorefrontListQuery,
  ): Promise<
    | { data: Record<string, unknown>[]; page: number; totalPages: number }
    | CursorPage<Record<string, unknown>>
  > {
    if (query.page !== undefined && query.after !== undefined) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        'INVALID_PAGINATION',
        'Send either page or after, not both.',
      );
    }
    const { page, after, limit = 10, sort = StoreSort.Newest } = query;
    if (page !== undefined && sort !== StoreSort.Newest) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        'INVALID_PAGINATION',
        'Sorting by price works with after, not with page.',
      );
    }
    const result = await this.findStorePage(query, {
      page,
      after,
      limit,
      sort,
    });
    return {
      ...result,
      data: result.data.map((product) => this.toStorefrontProduct(product)),
    };
  }

  /** Those that are published, by id, as shoppers see them in a list. */
  async findPublishedByIds(
    ids: Types.ObjectId[],
  ): Promise<Map<string, Record<string, unknown>>> {
    const products = await this.productModel
      .find({ _id: { $in: ids }, status: ProductStatus.Published })
      .populate('category')
      .exec();
    const views = await this.attachVariants(products);
    return new Map(
      views.map((one) => [String(one.id), this.toStorefrontProduct(one)]),
    );
  }

  private async findStorePage(
    query: StoreQuery,
    {
      page,
      after,
      limit,
      sort,
    }: { page?: number; after?: string; limit: number; sort: StoreSort },
  ) {
    // Decode first: a bad cursor is a 400 before any database work.
    if (sort !== StoreSort.Newest) {
      const from =
        after === undefined ? undefined : decodePriceCursor(after, sort);
      const match = await this.storeFilters.match(query);
      return this.findPricePage(match, sort, from, limit);
    }
    const from = after === undefined ? {} : cursorFilter(decodeCursor(after));
    const match = await this.storeFilters.match(query);
    return page !== undefined
      ? this.findPage(match, ProductSort.Newest, page, limit)
      : this.findCursorPage({ ...match, ...from }, limit);
  }

  /**
   * One cursor page by price. Two questions when the first doesn't fill it:
   * the products with a price, then the ones without. (MongoDB puts "no
   * price" before the cheapest; a shopper expects it at the end.)
   */
  private async findPricePage(
    match: Record<string, unknown>,
    sort: PriceSort,
    from: PriceCursor | undefined,
    limit: number,
  ): Promise<CursorPage<Record<string, unknown>>> {
    const find = (
      part: Record<string, unknown>,
      order: Record<string, 1 | -1>,
      count: number,
    ) =>
      this.productModel
        // $and: the price filter is about the same field.
        .find({ $and: [match, part] })
        .populate('category')
        .sort(order)
        .limit(count)
        .exec();

    const rows: ProductDocument[] = [];
    if (from?.price !== null) {
      const after = from && { price: from.price, id: from.id };
      rows.push(
        ...(await find(pricedAfter(sort, after), PRICE_ORDER[sort], limit + 1)),
      );
    }
    const missing = limit + 1 - rows.length;
    if (missing > 0) {
      rows.push(...(await find(unpricedAfter(from), UNPRICED_ORDER, missing)));
    }

    const hasMore = rows.length > limit;
    const products = rows.slice(0, limit);
    const last = products.at(-1);
    return {
      data: await this.attachVariants(products),
      nextCursor:
        hasMore && last
          ? encodePriceCursor(sort, {
              price: last.minPrice ?? null,
              id: last._id,
            })
          : null,
      hasMore,
    };
  }

  /**
   * One cursor page, newest first. Asks for limit + 1 rows: the extra row
   * only says "there is more", which is much cheaper than counting.
   */
  private async findCursorPage(
    match: Record<string, unknown>,
    limit: number,
  ): Promise<CursorPage<Record<string, unknown>>> {
    const products = await this.productModel
      .find(match)
      .populate('category')
      .sort(NEWEST_FIRST)
      .limit(limit + 1)
      .exec();
    const page = toCursorPage(products, limit);
    return { ...page, data: await this.attachVariants(page.data) };
  }

  /**
   * Search as you type (Phase 6, Step 6): published products whose clean
   * name STARTS WITH what was typed, A to Z, at most 10. Small answers:
   * only what a suggestion list shows.
   *
   * `^` + no "ignore case" option = a range in the { status, searchText }
   * index (searchText is already lowercase), so MongoDB jumps to it.
   *
   * Arabic letters can begin the Arabic name, or the `name` of a product
   * made before there were two: two questions, each with its own index.
   */
  async suggest(q: string): Promise<Record<string, unknown>[]> {
    const prefix = normalizeSearchText(q);
    if (!prefix) {
      return [];
    }
    const fields: ('searchText' | 'searchTextAr')[] = /\p{Script=Arabic}/u.test(
      prefix,
    )
      ? ['searchTextAr', 'searchText']
      : ['searchText'];
    const startsWith = { $regex: `^${this.escapeRegex(prefix)}` };
    const lists = await Promise.all(
      fields.map(async (field) => {
        const products = await this.productModel
          .find(
            { status: ProductStatus.Published, [field]: startsWith },
            {
              name: 1,
              nameAr: 1,
              slug: 1,
              coverImage: 1,
              minPrice: 1,
              [field]: 1,
            },
          )
          .sort({ [field]: 1 })
          .limit(10)
          .lean<(Product & { _id: Types.ObjectId })[]>()
          .exec();
        return products.map((product) => ({
          product,
          text: product[field] ?? '',
        }));
      }),
    );
    // One list again: A to Z, and nobody twice.
    const found = lists
      .flat()
      .sort((a, b) => (a.text < b.text ? -1 : a.text > b.text ? 1 : 0));
    const byId = new Map(
      found.map(({ product }) => [product._id.toString(), product]),
    );
    return [...byId].slice(0, 10).map(([id, p]) => ({
      id,
      name: p.name,
      nameAr: p.nameAr ?? null,
      slug: p.slug,
      coverImage: p.coverImage ?? null,
      minPrice: p.minPrice ?? null,
    }));
  }

  /** Storefront detail by slug; drafts and archived products are a 404. */
  async findPublishedBySlug(slug: string): Promise<Record<string, unknown>> {
    const clean = slug.trim().toLowerCase();
    // The same for everyone: kept in Redis for 10 min (Phase 6, Step 8).
    // ProductSummaryService deletes it after every change to the product,
    // its variants or their stock; CategoriesService after category changes.
    // A 404 is not cached (the loader throws).
    return this.cache.getOrBuild(productPageCacheKey(clean), 600, () =>
      this.loadPublishedBySlug(clean),
    );
  }

  /**
   * "Complete the set": what the staff picked, if she can buy it now. Not a
   * part of the product's page: that one is kept in Redis until the product
   * itself changes, and these change by themselves.
   */
  async findSet(slug: string): Promise<Record<string, unknown>[]> {
    const product = await this.productModel
      .findOne(
        { slug: slug.trim().toLowerCase(), status: ProductStatus.Published },
        { goesWith: 1 },
      )
      .lean<{ goesWith?: Types.ObjectId[] }>()
      .exec();
    if (!product) {
      throw new NotFoundException(`Product ${slug} not found`);
    }
    const ids = product.goesWith ?? [];
    if (ids.length === 0) return [];
    const found = await this.findPublishedByIds(ids);
    return ids.flatMap((id) => {
      const one = found.get(String(id));
      return one?.inStock ? [one] : [];
    });
  }

  private async loadPublishedBySlug(
    slug: string,
  ): Promise<Record<string, unknown>> {
    const product = await this.productModel
      .findOne({
        slug,
        status: ProductStatus.Published,
      })
      .populate('category')
      .exec();
    if (!product) {
      throw new NotFoundException(`Product ${slug} not found`);
    }
    const variants = await this.variantModel
      .find({ product: product._id, isActive: true })
      .sort({ createdAt: 1 })
      .exec();
    return this.toStorefrontProduct(await this.withVariants(product, variants));
  }

  async findOne(id: string): Promise<Record<string, unknown>> {
    const product = await this.findProductOrThrow(id);
    const variants = await this.variantModel
      .find({ product: product._id })
      .sort({ createdAt: 1 })
      .exec();
    return await this.withVariants(product, variants);
  }

  async update(
    id: string,
    dto: UpdateProductDto,
  ): Promise<Record<string, unknown>> {
    this.refuseProductLinks(dto);
    if (dto.category) {
      await this.ensureCategoryExists(dto.category);
    }

    const product = await this.findProductOrThrow(id);
    await this.assertSet(dto.goesWith, id);

    const current = discountOf(product);
    const nextType =
      dto.discountType !== undefined ? dto.discountType : current?.type;
    const nextValue =
      dto.discountValue !== undefined ? dto.discountValue : current?.value;
    this.assertDiscountPair(nextType, nextValue, 'product');

    const payload: Record<string, unknown> = { ...dto };
    delete payload.imageIds; // replaced by the claimed images below
    delete payload.imageColors; // the same
    if (dto.slug) {
      payload.slug = dto.slug.trim().toLowerCase();
    }
    if (dto.brand !== undefined) {
      payload.brandKey = brandKeyOf(dto.brand);
    }
    // The discount is written only through discountFields (Phase 9, Step 5).
    delete payload.discountType;
    delete payload.discountValue;
    if (dto.discountType !== undefined || dto.discountValue !== undefined) {
      Object.assign(
        payload,
        dto.discountType === null
          ? discountFields(null, null)
          : discountFields(nextType, nextValue),
      );
    }

    const lists = dto.imageColors ? await this.attributes.lists() : {};

    try {
      // A discount change changes the shown prices: product + summary in
      // one transaction.
      await this.connection.transaction(async (session) => {
        if (dto.name !== undefined || dto.nameAr !== undefined) {
          // Read again inside the transaction: the search text needs BOTH
          // names, and somebody may be changing the other one right now.
          const now = await this.productModel
            .findById(id, { name: 1, nameAr: 1 }, { session })
            .lean();
          Object.assign(
            payload,
            productSearchTexts(
              dto.name ?? now?.name ?? '',
              dto.nameAr === undefined ? now?.nameAr : dto.nameAr,
            ),
          );
        }
        if (dto.imageIds || dto.imageColors) {
          const now = await this.productModel
            .findById(id, { imageIds: 1, imageColors: 1 }, { session })
            .lean();
          payload.imageColors = photoColors(
            dto.imageIds ?? (now?.imageIds ?? []).map(String),
            dto.imageColors,
            now?.imageColors ?? [],
            lists,
          );
        }
        if (dto.imageIds) {
          Object.assign(
            payload,
            await this.productImages(product._id, dto.imageIds, session),
          );
        }
        const updated = await this.productModel
          .findByIdAndUpdate(id, payload, {
            returnDocument: 'after',
            runValidators: true,
            session,
          })
          .exec();
        if (!updated) {
          throw new NotFoundException(`Product ${id} not found`);
        }
        // Derived fields follow the names and the brand: not listed.
        const asked = Object.fromEntries(
          Object.entries(payload).filter(
            ([field]) =>
              !['searchText', 'searchTextAr', 'brandKey'].includes(field),
          ),
        );
        await this.audit.record(
          {
            action: 'product.update',
            target: { kind: 'product', id: updated._id },
            changes: changesBetween(product.toObject(), asked),
          },
          session,
        );
        // refresh() deletes the cached page under the NEW slug; a slug
        // change also leaves a page under the OLD one.
        await this.summaries.refresh(updated._id, session);
        if (product.slug !== updated.slug) {
          await this.cache.invalidate(
            [productPageCacheKey(product.slug)],
            session,
          );
        }
      });
      const updated = await this.productModel
        .findById(id)
        .populate('category')
        .exec();
      if (!updated) {
        throw new NotFoundException(`Product ${id} not found`);
      }
      const variants = await this.variantModel
        .find({ product: updated._id })
        .exec();
      return await this.withVariants(updated, variants);
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      this.throwIfDuplicate(error);
      throw error;
    }
  }

  async remove(id: string): Promise<Record<string, unknown>> {
    const product = await this.findProductOrThrow(id);
    const variants = await this.variantModel
      .find({ product: product._id })
      .exec();
    const variantIds = variants.map((v) => v._id);

    const movementCount = await this.movementModel
      .countDocuments({ variant: { $in: variantIds } })
      .exec();

    if (product.status === ProductStatus.Draft && movementCount === 0) {
      await this.connection.transaction(async (session) => {
        await this.variantModel
          .deleteMany({ product: product._id }, { session })
          .exec();
        await this.productModel.findByIdAndDelete(id, { session }).exec();
        // Their images are free again: orphan candidates (Step 7).
        await this.attachments.freeAll('product', [product._id], session);
        await this.attachments.freeAll('variant', variantIds, session);
        await this.audit.record(
          {
            action: 'product.delete',
            target: { kind: 'product', id: product._id },
            changes: { name: product.name, slug: product.slug },
          },
          session,
        );
      });
      return {
        deleted: true,
        id: product.id,
      };
    }

    await this.connection.transaction(async (session) => {
      await this.audit.record(
        {
          action: 'product.archive',
          target: { kind: 'product', id: product._id },
          changes: {
            status: { from: product.status, to: ProductStatus.Archived },
          },
        },
        session,
      );
      product.status = ProductStatus.Archived;
      await product.save({ session });
      await this.variantModel
        .updateMany({ product: product._id }, { isActive: false }, { session })
        .exec();
      await this.summaries.refresh(product._id, session);
    });

    const refreshed = await this.variantModel
      .find({ product: product._id })
      .exec();
    return await this.withVariants(product, refreshed);
  }

  async addVariant(
    productId: string,
    dto: CreateVariantDto,
    createdBy?: string,
  ): Promise<Record<string, unknown>> {
    throwIfImageLinks(refuseImageLinks(dto, VARIANT_LINK_FIELDS));
    const product = await this.findProductOrThrow(productId);
    this.assertDiscountPair(dto.discountType, dto.discountValue, 'variant');
    this.assertVariantDiscountVsPrice(dto);
    const input = {
      ...dto,
      ...pickOptions(dto, await this.attributes.lists()),
    };

    try {
      // Variant + its initial-stock movement: both or neither.
      // Variant + its movement + the product summary: all or nothing.
      const variant = await this.connection.transaction(async (session) => {
        const created = await this.createVariantDoc(
          product._id,
          product.slug,
          input,
          createdBy,
          session,
        );
        await this.summaries.refresh(product._id, session);
        await this.audit.record(
          {
            action: 'variant.create',
            target: { kind: 'variant', id: created._id },
            changes: {
              product: String(product._id),
              sku: created.sku,
              price: created.price,
              stock: created.stock,
            },
          },
          session,
        );
        return created;
      });
      return this.toVariantResponse(
        variant,
        product,
        await this.attributes.listsFor([variant]),
      );
    } catch (error) {
      this.throwIfDuplicate(error);
      throw error;
    }
  }

  async updateVariant(
    productId: string,
    variantId: string,
    dto: UpdateVariantDto,
  ): Promise<Record<string, unknown>> {
    throwIfImageLinks(refuseImageLinks(dto, VARIANT_LINK_FIELDS));
    const product = await this.findProductOrThrow(productId);
    const variant = await this.findVariantForProduct(productId, variantId);

    const current = discountOf(variant);
    const nextType =
      dto.discountType !== undefined ? dto.discountType : current?.type;
    const nextValue =
      dto.discountValue !== undefined ? dto.discountValue : current?.value;
    this.assertDiscountPair(nextType, nextValue, 'variant');

    const nextPrice = dto.price ?? variant.price;
    this.assertVariantDiscountVsPrice({
      price: nextPrice,
      discountType: nextType,
      discountValue: nextValue,
    });

    if (dto.stock !== undefined) {
      throw new BadRequestException(
        'Use inventory adjust endpoint to change stock',
      );
    }

    const payload: Record<string, unknown> = {
      ...dto,
      ...pickOptions(dto, await this.attributes.lists(), {
        sizeKey: variant.sizeKey,
        colorKey: variant.colorKey,
        options: variant.toObject({ flattenMaps: true }).options,
      }),
    };
    delete payload.stock;
    delete payload.imageIds; // replaced by the claimed images below
    if (dto.sku) {
      payload.sku = dto.sku.trim().toUpperCase();
    }
    delete payload.discountType;
    delete payload.discountValue;
    if (dto.discountType !== undefined || dto.discountValue !== undefined) {
      Object.assign(
        payload,
        dto.discountType === null
          ? discountFields(null, null)
          : discountFields(nextType, nextValue),
      );
    }

    try {
      // Price, discount or isActive may change the summary: same transaction.
      const updated = await this.connection.transaction(async (session) => {
        if (dto.imageIds) {
          Object.assign(
            payload,
            await this.variantImages(variant._id, dto.imageIds, session),
          );
        }
        const changed = await this.variantModel
          .findByIdAndUpdate(variantId, payload, {
            returnDocument: 'after',
            runValidators: true,
            session,
          })
          .exec();
        if (!changed) {
          throw new NotFoundException(`Variant ${variantId} not found`);
        }
        await this.audit.record(
          {
            action: 'variant.update',
            target: { kind: 'variant', id: changed._id },
            changes: changesBetween(variant.toObject(), payload),
          },
          session,
        );
        await this.summaries.refresh(product._id, session);
        return changed;
      });
      return this.toVariantResponse(
        updated,
        product,
        await this.attributes.listsFor([updated]),
      );
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      this.throwIfDuplicate(error);
      throw error;
    }
  }

  async removeVariant(
    productId: string,
    variantId: string,
  ): Promise<Record<string, unknown>> {
    await this.findProductOrThrow(productId);
    const variant = await this.findVariantForProduct(productId, variantId);

    const count = await this.variantModel
      .countDocuments({ product: productId })
      .exec();
    if (count <= 1) {
      throw new BadRequestException('Cannot delete the last variant');
    }

    await this.connection.transaction(async (session) => {
      await this.variantModel.findByIdAndDelete(variantId, { session }).exec();
      await this.attachments.freeAll('variant', [variant._id], session);
      await this.summaries.refresh(variant.product, session);
      await this.audit.record(
        {
          action: 'variant.delete',
          target: { kind: 'variant', id: variant._id },
          changes: { product: String(variant.product), sku: variant.sku },
        },
        session,
      );
    });
    return {
      deleted: true,
      id: variant.id,
    };
  }

  async adjustInventory(
    variantId: string,
    dto: AdjustInventoryDto,
    createdBy?: string,
  ): Promise<Record<string, unknown>> {
    if (!isValidObjectId(variantId)) {
      throw new NotFoundException(`Variant ${variantId} not found`);
    }
    if (dto.quantity === 0) {
      throw new BadRequestException('quantity must not be zero');
    }

    const type = dto.type ?? InventoryMovementType.Adjustment;

    // ONE atomic operation: the stock check (in the filter) and the change
    // ($inc) happen together inside MongoDB, so two concurrent requests can't
    // both read the same old value (no lost update, no overselling).
    // Never do read -> calculate in JS -> save for values many requests change.
    //
    // The transaction makes "change stock" + "write the movement" one unit:
    // if the movement can't be written, the stock change is rolled back, so
    // the ledger always explains the stock. (Atomic update = no race;
    // transaction = no partial write. We need both.)
    const filter =
      dto.quantity < 0
        ? { _id: variantId, stock: { $gte: -dto.quantity } }
        : { _id: variantId };

    const { variant, movement } = await this.connection.transaction(
      async (session) => {
        const variant = await this.variantModel
          .findOneAndUpdate(
            filter,
            { $inc: { stock: dto.quantity } },
            { returnDocument: 'after', session },
          )
          .exec();

        if (!variant) {
          const exists = await this.variantModel
            .exists({ _id: variantId })
            .session(session);
          if (!exists) {
            throw new NotFoundException(`Variant ${variantId} not found`);
          }
          throw new BadRequestException('Insufficient stock');
        }

        // The real value after OUR update, straight from the database.
        const balanceAfter = variant.stock;
        // Sold out or back in stock: the product's inStock may change.
        await this.summaries.afterStockChange(
          variant.product,
          balanceAfter - dto.quantity,
          balanceAfter,
          session,
        );

        // Array form: create(doc, { session }) would treat the options
        // object as a second document!
        const [movement] = await this.movementModel.create(
          [
            {
              variant: variant._id,
              type,
              quantity: dto.quantity,
              balanceAfter,
              reason: dto.reason,
              createdBy: createdBy ? new Types.ObjectId(createdBy) : undefined,
            },
          ],
          { session },
        );
        await this.audit.record(
          {
            action: 'inventory.adjust',
            target: { kind: 'variant', id: variant._id },
            changes: {
              stock: { from: balanceAfter - dto.quantity, to: balanceAfter },
              quantity: dto.quantity,
              type,
              reason: dto.reason,
            },
          },
          session,
        );
        return { variant, movement };
      },
    );

    return {
      variant: this.variantToJson(variant),
      movement: movement.toJSON(),
    };
  }

  async listMovements(
    variantId: string,
    page = 1,
    limit = 10,
  ): Promise<{
    data: InventoryMovement[];
    page: number;
    totalPages: number;
  }> {
    if (!isValidObjectId(variantId)) {
      throw new NotFoundException(`Variant ${variantId} not found`);
    }
    const variant = await this.variantModel.findById(variantId).exec();
    if (!variant) {
      throw new NotFoundException(`Variant ${variantId} not found`);
    }

    const skip = (page - 1) * limit;
    const filter = { variant: variant._id };
    const [data, total] = await Promise.all([
      this.movementModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .exec(),
      this.movementModel.countDocuments(filter).exec(),
    ]);

    return {
      data,
      page,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  private async createVariantDoc(
    productId: Types.ObjectId,
    productSlug: string,
    dto: CreateVariantDto,
    createdBy: string | undefined,
    session: ClientSession,
  ): Promise<ProductVariantDocument> {
    const stock = dto.stock ?? 0;
    const options = dto.options ?? {};
    const sku = await this.resolveSku(productSlug, options, dto.sku, session);
    const variantId = new Types.ObjectId();
    const images = dto.imageIds
      ? await this.variantImages(variantId, dto.imageIds, session)
      : { images: dto.images ?? [] };
    const [variant] = await this.variantModel.create(
      [
        {
          _id: variantId,
          product: productId,
          sku,
          barcode: dto.barcode,
          options,
          sizeKey: dto.sizeKey ?? null,
          colorKey: dto.colorKey ?? null,
          price: dto.price,
          compareAtPrice: dto.compareAtPrice,
          stock,
          lowStockThreshold: dto.lowStockThreshold ?? 5,
          isActive: dto.isActive ?? true,
          ...images,
          ...discountFields(dto.discountType, dto.discountValue),
        },
      ],
      { session },
    );

    if (stock > 0) {
      await this.movementModel.create(
        [
          {
            variant: variant._id,
            type: InventoryMovementType.Purchase,
            quantity: stock,
            balanceAfter: stock,
            reason: 'Initial stock on create',
            createdBy: createdBy ? new Types.ObjectId(createdBy) : undefined,
          },
        ],
        { session },
      );
    }

    return variant;
  }

  private async attachVariants(
    products: ProductDocument[],
  ): Promise<Record<string, unknown>[]> {
    if (!products.length) {
      return [];
    }
    const ids = products.map((p) => p._id);
    const variants = await this.variantModel
      .find({ product: { $in: ids } })
      .sort({ createdAt: 1 })
      .exec();
    const byProduct = new Map<string, ProductVariantDocument[]>();
    for (const variant of variants) {
      const key = variant.product.toString();
      const list = byProduct.get(key) ?? [];
      list.push(variant);
      byProduct.set(key, list);
    }
    const lists = await this.attributes.listsFor(variants);
    return products.map((product) =>
      this.toProductResponse(
        product,
        byProduct.get(product._id.toString()) ?? [],
        lists,
      ),
    );
  }

  /**
   * What a shopper may see of a product. The exact stock count and
   * thresholds are business data: shoppers only get `inStock`.
   */
  private toStorefrontProduct(
    product: Record<string, unknown>,
  ): Record<string, unknown> {
    const variants = (product.variants as Record<string, unknown>[])
      .filter((variant) => variant.isActive !== false)
      .map((variant) => {
        const visible: Record<string, unknown> = {
          ...variant,
          inStock: Number(variant.stock) > 0,
        };
        delete visible.stock;
        delete visible.lowStockThreshold;
        delete visible.isActive;
        return visible;
      });
    // Ratings (Phase 9): the average from the copied sum and count, 1 decimal.
    const ratingCount = Number(product.ratingCount ?? 0);
    const ratingSum = Number(product.ratingSum ?? 0);
    const shown: Record<string, unknown> = {
      ...product,
      variants,
      ratingCount,
      ratingAverage: ratingCount
        ? Math.round((ratingSum / ratingCount) * 10) / 10
        : null,
    };
    delete shown.ratingSum;
    delete shown.goesWith; // GET /store/products/:slug/set
    return shown;
  }

  /** One product; a list of them loads the lists once (attachVariants). */
  private async withVariants(
    product: ProductDocument,
    variants: ProductVariantDocument[],
  ): Promise<Record<string, unknown>> {
    const lists = await this.attributes.listsFor(variants);
    return this.toProductResponse(product, variants, lists);
  }

  private toProductResponse(
    product: ProductDocument,
    variants: ProductVariantDocument[],
    lists: OptionLists,
  ): Record<string, unknown> {
    const json = product.toJSON() as unknown as Record<string, unknown>;
    json.imageSet = withColors(json);
    json.variants = variants.map((v) =>
      this.toVariantResponse(v, product, lists),
    );
    return json;
  }

  private toVariantResponse(
    variant: ProductVariantDocument,
    product: DiscountSource,
    lists: OptionLists,
  ): Record<string, unknown> {
    // From the document, not its JSON: the JSON has the API's shape
    // (discountType, discountValue), where discountOf() finds nothing.
    const effectiveDiscount = effectiveDiscountFor(variant, product);
    return {
      ...this.variantToJson(variant),
      size: shownSize(lists, variant.sizeKey),
      color: shownColor(lists, variant.colorKey),
      effectiveDiscount,
      effectivePrice: computeEffectivePrice(variant.price, effectiveDiscount),
    };
  }

  private variantToJson(
    variant: ProductVariantDocument,
  ): Record<string, unknown> {
    return variant.toJSON() as unknown as Record<string, unknown>;
  }

  private async findProductOrThrow(id: string): Promise<ProductDocument> {
    if (!isValidObjectId(id)) {
      throw new NotFoundException(`Product ${id} not found`);
    }
    const product = await this.productModel
      .findById(id)
      .populate('category')
      .exec();
    if (!product) {
      throw new NotFoundException(`Product ${id} not found`);
    }
    return product;
  }

  private async findVariantForProduct(
    productId: string,
    variantId: string,
  ): Promise<ProductVariantDocument> {
    if (!isValidObjectId(variantId)) {
      throw new NotFoundException(`Variant ${variantId} not found`);
    }
    const variant = await this.variantModel
      .findOne({ _id: variantId, product: productId })
      .exec();
    if (!variant) {
      throw new NotFoundException(`Variant ${variantId} not found`);
    }
    return variant;
  }

  /** Products that exist, and not the product itself. */
  private async assertSet(ids: string[] | undefined, self?: string) {
    if (!ids?.length) return;
    const found = await this.productModel.countDocuments({
      _id: { $in: ids },
    });
    if (found !== ids.length || (self && ids.includes(self))) {
      throw new BadRequestException(
        'goesWith must be other products that exist',
      );
    }
  }

  private async ensureCategoryExists(categoryId: string): Promise<void> {
    if (!isValidObjectId(categoryId)) {
      throw new BadRequestException('Invalid category id');
    }
    const category = await this.categoryModel.findById(categoryId).exec();
    if (!category) {
      throw new BadRequestException('Category not found');
    }
  }

  private assertDiscountPair(
    type: DiscountType | null | undefined,
    value: number | null | undefined,
    label: string,
  ): void {
    const hasType = type !== undefined && type !== null;
    const hasValue = value !== undefined && value !== null;

    if (hasType !== hasValue) {
      throw new BadRequestException(
        `${label} discountType and discountValue must both be set or both null`,
      );
    }
    if (!hasType || !hasValue) {
      return;
    }
    if (type === DiscountType.Percentage) {
      if (value <= 0 || value > 100) {
        throw new BadRequestException(
          `${label} percentage discount must be between 1 and 100`,
        );
      }
    }
    if (type === DiscountType.Amount && value < 0) {
      throw new BadRequestException(`${label} amount discount must be >= 0`);
    }
  }

  private assertVariantDiscountVsPrice(input: {
    price: number;
    discountType?: DiscountType | null;
    discountValue?: number | null;
  }): void {
    if (
      input.discountType === DiscountType.Amount &&
      input.discountValue != null &&
      input.discountValue > input.price
    ) {
      throw new BadRequestException(
        'amount discount cannot exceed variant price',
      );
    }
  }

  /**
   * Keeps letters of ANY language (Arabic names used to give an empty slug
   * and a 500). "أكواب سيراميك" -> "أكواب-سيراميك".
   */
  private slugify(value: string): string {
    return (
      value
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, '-')
        .replace(/^-+|-+$/g, '') || 'product'
    );
  }

  private async resolveSku(
    productSlug: string,
    options: Record<string, string> | Map<string, string>,
    explicitSku: string | undefined,
    session: ClientSession,
  ): Promise<string> {
    if (explicitSku?.trim()) {
      return explicitSku.trim().toUpperCase();
    }
    const base = this.buildSkuFromOptions(productSlug, options);
    let candidate = base;
    let suffix = 0;
    // With the session, this also sees SKUs created earlier in the same
    // transaction (e.g. two variants of the same new product).
    while (
      await this.variantModel.exists({ sku: candidate }).session(session)
    ) {
      suffix += 1;
      candidate = `${base}_${suffix}`;
    }
    return candidate;
  }

  private buildSkuFromOptions(
    productSlug: string,
    options: Record<string, string> | Map<string, string>,
  ): string {
    const base = productSlug.replace(/-/g, '_').toUpperCase() || 'PRODUCT';
    const entries =
      options instanceof Map
        ? Array.from(options.entries())
        : Object.entries(options);
    if (!entries.length) {
      return `${base}_DEFAULT`;
    }
    entries.sort(([a], [b]) => a.localeCompare(b));
    const parts = entries.map(([, value]) =>
      value
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, '_')
        .replace(/^_+|_+$/g, ''),
    );
    return `${base}_${parts.join('_')}`;
  }

  private escapeRegex(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  private throwIfDuplicate(error: unknown): void {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code: number }).code === 11000
    ) {
      const keyPattern = (error as { keyPattern?: Record<string, number> })
        .keyPattern;
      if (keyPattern?.sku) {
        throw new ConflictException('SKU already exists');
      }
      throw new ConflictException('Slug already exists');
    }
  }
}
