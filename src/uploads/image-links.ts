import { HttpStatus } from '@nestjs/common';
import { ApiException } from '../common/errors/api-exception';

/**
 * Phase 7, Step 8: image LINKS are refused on every write. An image must
 * come from the upload flow (POST /admin/uploads → imageIds), so it is
 * checked, resized and stripped of EXIF. Links already in the database
 * still read fine.
 *
 * The DTOs keep the old fields (with @Allow) on purpose: otherwise the
 * ValidationPipe would silently DROP them, and an old app would think its
 * image was saved.
 *
 * Any value counts, even [] or null: the field itself is the old way.
 */
export function refuseImageLinks(
  body: object,
  fields: readonly string[],
  prefix = '',
): string[] {
  return fields
    .filter((f) => (body as Record<string, unknown>)[f] !== undefined)
    .map((f) => `${prefix}${f}`);
}

export function throwIfImageLinks(sent: string[]): void {
  if (sent.length) {
    throw new ApiException(
      HttpStatus.BAD_REQUEST,
      'USE_IMAGE_IDS',
      'Image links are no longer accepted: upload the image (POST /admin/uploads) and send its id in imageIds / imageId',
      { fields: sent },
    );
  }
}

export const PRODUCT_LINK_FIELDS = ['coverImage', 'images'] as const;
export const VARIANT_LINK_FIELDS = ['images'] as const;
export const CATEGORY_LINK_FIELDS = ['image'] as const;
