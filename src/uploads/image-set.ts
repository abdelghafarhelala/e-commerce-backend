import { Types } from 'mongoose';

/**
 * One image as the apps receive it (Phase 7, Step 5): every size's public
 * link, and the original's shape so the app can reserve the right space
 * before the image loads (the page doesn't "jump").
 */
export interface ImageSetItem {
  // (Banners are larger: upload-keys.ts.)
  small: string; // 200 px: lists, cart
  medium: string; // 600 px: product page
  large: string; // 1200 px: zoom
  width: number;
  height: number;
}

/** Stored inside products, variants, categories and banners (no _id per item). */
export const ImageSetItemSchemaDef = {
  small: String,
  medium: String,
  large: String,
  width: Number,
  height: Number,
  _id: false,
} as const;

/** A product's photo that shows one color (the website, Step 1). */
export interface ImageColor {
  imageId: Types.ObjectId;
  colorKey: string;
}

/** null: a photo of every color, or nobody said. */
export const colorOfImage = (
  colors: ImageColor[] | undefined,
  imageId: Types.ObjectId | undefined,
): string | null =>
  colors?.find((one) => String(one.imageId) === String(imageId))?.colorKey ??
  null;

interface WithImages {
  imageIds?: Types.ObjectId[];
  imageSet?: ImageSetItem[];
  images?: string[];
  coverImage?: string | null;
}

/**
 * The picture of a cart line or an order line: the variant's first image,
 * else the product's first photo of the variant's color, else the product's
 * cover, in the SMALL size. Old products (typed URLs,
 * before Phase 7) fall back to their URL, with no upload id.
 */
export function lineImage(
  variant: (WithImages & { colorKey?: string | null }) | null | undefined,
  product: (WithImages & { imageColors?: ImageColor[] }) | null | undefined,
): { image: string | null; imageId: Types.ObjectId | null } {
  const ofColor = variant?.colorKey
    ? (product?.imageIds ?? []).findIndex(
        (id) => colorOfImage(product?.imageColors, id) === variant.colorKey,
      )
    : -1;
  for (const [owner, index] of [
    [variant, 0],
    [product, ofColor],
    [product, 0],
  ] as const) {
    const image = owner?.imageSet?.[index];
    if (image) {
      return { image: image.small, imageId: owner.imageIds?.[index] ?? null };
    }
  }
  return {
    image: variant?.images?.[0] ?? product?.coverImage ?? null,
    imageId: null,
  };
}
