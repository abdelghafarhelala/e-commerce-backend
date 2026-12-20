import { Types } from 'mongoose';

/**
 * One image as the apps receive it (Phase 7, Step 5): every size's public
 * link, and the original's shape so the app can reserve the right space
 * before the image loads (the page doesn't "jump").
 */
export interface ImageSetItem {
  small: string; // 200 px: lists, cart
  medium: string; // 600 px: product page
  large: string; // 1200 px: zoom
  width: number;
  height: number;
}

/** Stored inside products, variants and categories (no _id per item). */
export const ImageSetItemSchemaDef = {
  small: String,
  medium: String,
  large: String,
  width: Number,
  height: Number,
  _id: false,
} as const;

interface WithImages {
  imageIds?: Types.ObjectId[];
  imageSet?: ImageSetItem[];
  images?: string[];
  coverImage?: string | null;
}

/**
 * The picture of a cart line or an order line: the variant's first image,
 * else the product's cover, in the SMALL size. Old products (typed URLs,
 * before Phase 7) fall back to their URL, with no upload id.
 */
export function lineImage(
  variant: WithImages | null | undefined,
  product: WithImages | null | undefined,
): { image: string | null; imageId: Types.ObjectId | null } {
  for (const owner of [variant, product]) {
    const first = owner?.imageSet?.[0];
    if (first) {
      return { image: first.small, imageId: owner.imageIds?.[0] ?? null };
    }
  }
  return {
    image: variant?.images?.[0] ?? product?.coverImage ?? null,
    imageId: null,
  };
}
