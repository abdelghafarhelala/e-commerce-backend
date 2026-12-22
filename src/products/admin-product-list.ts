import type { PipelineStage } from 'mongoose';
import { ProductStatus } from './enums/product-status.enum';

/**
 * Stock questions of the dashboard's product list: "sort by stock", "only
 * the low ones", and the totals above the table.
 *
 * The stock is added up when somebody asks. It is not a copy on the product
 * (like minPrice), because then EVERY sale would have to update the copy,
 * and checkout would pay for a list that only admins open. Asking takes
 * about half a second with 100,000 products and 225,000 sizes.
 */
export enum ProductSort {
  Newest = 'newest',
  Oldest = 'oldest',
  PriceAsc = 'price_asc',
  PriceDesc = 'price_desc',
  StockAsc = 'stock_asc',
  StockDesc = 'stock_desc',
}

export enum StockFilter {
  /** Customers can buy at least one size. */
  In = 'in',
  /** In stock, but at least one size is at its warning limit or under it. */
  Low = 'low',
  /** Has sizes for sale, and all of them are at 0. */
  Out = 'out',
}

export interface ProductTotals {
  total: number;
  inStock: number;
  lowStock: number;
  /** Minor units: every piece at its full price, before discounts. */
  inventoryValue: number;
  /** Of the "from" prices, which is what the price filter compares. */
  highestPrice: number;
}

const isStock: Record<StockFilter, Record<string, unknown>> = {
  [StockFilter.In]: { stock: { $gt: 0 } },
  [StockFilter.Low]: { stock: { $gt: 0 }, lowSizes: { $gt: 0 } },
  [StockFilter.Out]: { stock: 0, sizes: { $gt: 0 } },
};

/**
 * One row per product that matches: { _id, minPrice, sizes, stock, lowSizes,
 * value }, from its active sizes.
 *
 * It puts the products and all the sizes in one pile ($unionWith) and groups
 * the pile by product: two reads. A $lookup asks for the sizes of each
 * product separately: 100,000 small reads, 10 times slower.
 */
function withStock(
  sizesCollection: string,
  match: Record<string, unknown>,
): PipelineStage[] {
  return [
    { $match: match },
    { $project: { found: { $literal: true }, minPrice: 1, createdAt: 1 } },
    {
      $unionWith: {
        coll: sizesCollection,
        pipeline: [
          { $match: { isActive: { $ne: false } } },
          {
            $project: {
              _id: '$product',
              sizes: { $literal: 1 },
              stock: 1,
              lowSizes: {
                $cond: [
                  {
                    $lte: ['$stock', { $ifNull: ['$lowStockThreshold', 5] }],
                  },
                  1,
                  0,
                ],
              },
              value: { $multiply: ['$stock', '$price'] },
            },
          },
        ],
      },
    },
    {
      $group: {
        _id: '$_id',
        found: { $max: '$found' },
        minPrice: { $max: '$minPrice' },
        createdAt: { $max: '$createdAt' },
        sizes: { $sum: '$sizes' },
        stock: { $sum: '$stock' },
        lowSizes: { $sum: '$lowSizes' },
        value: { $sum: '$value' },
      },
    },
    // Sizes of products that don't match came along: drop them.
    { $match: { found: true } },
  ];
}

const sortBy: Record<ProductSort, Record<string, 1 | -1>> = {
  [ProductSort.Newest]: { createdAt: -1, _id: -1 },
  [ProductSort.Oldest]: { createdAt: 1, _id: 1 },
  [ProductSort.PriceAsc]: { empty: 1, minPrice: 1, _id: -1 },
  [ProductSort.PriceDesc]: { empty: 1, minPrice: -1, _id: -1 },
  [ProductSort.StockAsc]: { empty: 1, stock: 1, _id: -1 },
  [ProductSort.StockDesc]: { empty: 1, stock: -1, _id: -1 },
};

/** One page of ids, in order, and how many products match in all. */
export function productIdsPipeline(options: {
  sizesCollection: string;
  match: Record<string, unknown>;
  sort: ProductSort;
  stock: StockFilter | undefined;
  skip: number;
  limit: number;
}): PipelineStage[] {
  const { sizesCollection, match, sort, stock, skip, limit } = options;
  return [
    ...withStock(sizesCollection, match),
    ...(stock ? [{ $match: isStock[stock] }] : []),
    // Nothing for sale: no price and no stock to compare, so always last.
    { $set: { empty: { $eq: ['$sizes', 0] } } },
    {
      $facet: {
        page: [
          { $sort: sortBy[sort] },
          { $skip: skip },
          { $limit: limit },
          { $project: { _id: 1 } },
        ],
        count: [{ $count: 'total' }],
      },
    },
  ];
}

/** Archived products are not counted: they are not sold any more. */
export function productTotalsPipeline(
  sizesCollection: string,
): PipelineStage[] {
  const isIn = { $gt: ['$stock', 0] };
  const isLow = { $and: [isIn, { $gt: ['$lowSizes', 0] }] };
  return [
    ...withStock(sizesCollection, {
      status: { $ne: ProductStatus.Archived },
    }),
    {
      $group: {
        _id: null,
        total: { $sum: 1 },
        inStock: { $sum: { $cond: [isIn, 1, 0] } },
        lowStock: { $sum: { $cond: [isLow, 1, 0] } },
        inventoryValue: { $sum: '$value' },
        highestPrice: { $max: '$minPrice' },
      },
    },
    { $project: { _id: 0 } },
    // No product has a price yet: $max of nothing is null.
    { $set: { highestPrice: { $ifNull: ['$highestPrice', 0] } } },
  ];
}
