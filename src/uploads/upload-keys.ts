import { UploadPurpose } from './upload-state';

/**
 * Every file name ("key") in the bucket is chosen HERE, from the upload's
 * id, never by the app. If the app could choose, it could send
 * `../../products/other.jpg` or overwrite someone else's file.
 */

/**
 * The image widths we make, in pixels (Step 4). A plain object, not a
 * number `enum`: TypeScript number enums also contain their own names.
 */
export const IMAGE_WIDTHS = {
  small: 200, // lists, cart
  medium: 600, // product page
  large: 1200, // zoom
} as const;

export type ImageSizeName = keyof typeof IMAGE_WIDTHS;

/** A banner fills a whole phone, or a whole computer screen. */
const BANNER_WIDTHS: Record<ImageSizeName, number> = {
  small: 480,
  medium: 1000,
  large: 2000,
};

export const widthsFor = (
  purpose: UploadPurpose,
): Record<ImageSizeName, number> =>
  purpose === UploadPurpose.BannerImage ? BANNER_WIDTHS : IMAGE_WIDTHS;

export type ImageKeys = Record<ImageSizeName, string>;

/** Where the original waits, private, until the job has checked it. */
export function incomingKey(uploadId: string): string {
  return `incoming/${uploadId}`;
}

/** The public WebP copies. A key is used once and never changes (Step 6). */
export function imageKeys(uploadId: string, purpose: UploadPurpose): ImageKeys {
  const widths = widthsFor(purpose);
  const key = (size: ImageSizeName) =>
    `images/${uploadId}/${widths[size]}.webp`;
  return { small: key('small'), medium: key('medium'), large: key('large') };
}
