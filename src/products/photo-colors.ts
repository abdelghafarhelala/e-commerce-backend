import { HttpStatus } from '@nestjs/common';
import { Types } from 'mongoose';
import { ListKind, type OptionLists } from '../attributes/option-lists';
import { ApiException } from '../common/errors/api-exception';
import { type ImageColor, colorOfImage } from '../uploads/image-set';
import type { ImageColorDto } from './dto/image-color.dto';
import { unknownKey } from './variant-options';

/**
 * The website, Step 1: which photo belongs to which color, for the photos a
 * product will have after this save.
 *
 * `sent` undefined: today's dashboard, which only knows imageIds. The photos
 * that stay keep their color, wherever they moved to.
 */
export function photoColors(
  imageIds: string[],
  sent: ImageColorDto[] | null | undefined,
  now: ImageColor[],
  lists: OptionLists,
): ImageColor[] {
  if (!sent) {
    return now.filter(({ imageId }) => imageIds.includes(String(imageId)));
  }
  const notHere = sent
    .map(({ imageId }) => imageId)
    .filter((id) => !imageIds.includes(id));
  if (notHere.length) {
    throw new ApiException(
      HttpStatus.BAD_REQUEST,
      'IMAGE_NOT_ON_PRODUCT',
      'imageColors names photos that are not in the imageIds of this product',
      { imageIds: notHere },
    );
  }
  return sent.map(({ imageId, colorKey }) => {
    if (!lists.color?.values.some(({ key }) => key === colorKey)) {
      throw unknownKey(ListKind.Color, colorKey);
    }
    return { imageId: new Types.ObjectId(imageId), colorKey };
  });
}

/** Each photo with its color, so the website only has to filter. */
export const withColors = (json: Record<string, unknown>) => {
  const ids = json.imageIds as Types.ObjectId[];
  return (json.imageSet as object[]).map((image, i) => ({
    ...image,
    colorKey: colorOfImage(json.imageColors as ImageColor[], ids[i]),
  }));
};
