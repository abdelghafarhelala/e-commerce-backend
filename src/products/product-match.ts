import { BadRequestException } from '@nestjs/common';
import { isValidObjectId, Types } from 'mongoose';
import { brandKeyOf, searchWords } from '../common/text/search-text';
import type { ProductQueryDto } from './dto/product-query.dto';
import { ProductStatus } from './enums/product-status.enum';

/** The product-level filters shared by every list (no paging, no variants). */
export function buildProductMatch(
  query: ProductQueryDto,
  search: 'words' | 'typing' = 'words',
): Record<string, unknown> {
  if (
    query.minPrice !== undefined &&
    query.maxPrice !== undefined &&
    query.minPrice > query.maxPrice
  ) {
    throw new BadRequestException('minPrice cannot be greater than maxPrice');
  }

  const productMatch: Record<string, unknown> = {};

  if (query.search?.trim()) {
    // Text index on the clean name (Phase 6, Step 6). Each word in quotes:
    // a product must contain ALL the words (without quotes, $text means
    // ANY of them). The words only hold letters and digits, so they can't
    // break out of the quotes.
    const words = searchWords(query.search);
    if (words.length && search === 'typing') {
      // The dashboard searches at every pause in the typing: "paj" must
      // already find "pajamas". The text index knows whole words only, so
      // this reads every name. Fine for a few admins, not for the shop.
      productMatch.$and = words.map((word) => ({
        searchText: { $regex: `(^| )${word}` },
      }));
    } else if (words.length) {
      productMatch.$text = {
        $search: words.map((word) => `"${word}"`).join(' '),
      };
    } else {
      productMatch._id = { $in: [] }; // only punctuation: nothing to find
    }
  }
  if (query.category) {
    if (!isValidObjectId(query.category)) {
      throw new BadRequestException('Invalid category id');
    }
    productMatch.category = new Types.ObjectId(query.category);
  }
  const brandKey = brandKeyOf(query.brand);
  if (brandKey) {
    productMatch.brandKey = brandKey;
  } else if (query.brand?.trim()) {
    productMatch._id = { $in: [] }; // only punctuation: no brand is that
  }
  if (query.status) {
    productMatch.status = query.status;
  } else if (brandKey) {
    // Admin list (any status): naming every status lets MongoDB use
    // { status, brandKey, createdAt, _id } and merge the three sorted
    // runs, instead of sorting this brand's products in memory.
    productMatch.status = { $in: Object.values(ProductStatus) };
  }

  // Price, stock and discount read the variant SUMMARY saved on the
  // product (Phase 6, Step 5), not the variants: no join, one collection.
  // The price is the "from" price the shopper sees (after discount).
  if (query.minPrice !== undefined || query.maxPrice !== undefined) {
    const range: Record<string, number> = {};
    if (query.minPrice !== undefined) range.$gte = query.minPrice;
    if (query.maxPrice !== undefined) range.$lte = query.maxPrice;
    productMatch.minPrice = range;
  }
  if (query.inStock === true) {
    productMatch.inStock = true;
  }
  if (query.hasDiscount === true) {
    productMatch.hasDiscount = true;
  }
  return productMatch;
}
