import sharp from 'sharp';
import { IMAGE_WIDTHS, type ImageSizeName } from './upload-keys';

/**
 * Bigger than any phone photo (a 50 MP camera: 8160 × 6120 = 49.9 M is
 * over it, but phones save 12 MP by default). 40 M RGB pixels need about
 * 120 MB of memory to decode: fine for one worker. A 30,000 × 30,000 PNG
 * (900 M pixels, 2.7 GB) is refused before it is decoded.
 */
export const MAX_INPUT_PIXELS = 40_000_000;

/** What we accept, as sharp names the REAL format (from the file's bytes). */
const ALLOWED_FORMATS = new Set(['jpeg', 'png', 'webp']);

/** WebP quality: 80 looks like the original and is about 30% smaller than JPEG. */
const WEBP_QUALITY = 80;

/** The file is not something we accept. The reason is shown to the admin. */
export class ImageRejectedError extends Error {
  override name = 'ImageRejectedError';
}

export interface ProcessedImage {
  /** Of the original, upright. */
  width: number;
  height: number;
  files: Record<ImageSizeName, Buffer>;
}

/**
 * Checks what the file REALLY is and makes the three WebP sizes.
 * Pure: bytes in, bytes out. The job (image.processor.ts) does the storage
 * and the database around it.
 */
export async function processImage(
  input: Buffer,
  widths: Record<ImageSizeName, number> = IMAGE_WIDTHS,
): Promise<ProcessedImage> {
  // 1. What is it really? sharp reads the header ("magic bytes" and more),
  //    never the name or the type the app declared.
  let meta: sharp.Metadata;
  try {
    meta = await sharp(input).metadata();
  } catch {
    throw new ImageRejectedError('not an image');
  }
  // sharp can also read SVG, HEIC, GIF, TIFF, PDF...: we only take our 3.
  if (!ALLOWED_FORMATS.has(meta.format)) {
    throw new ImageRejectedError(`image type not allowed: ${meta.format}`);
  }
  // 2. Pixels, not bytes: the header says the size, so a bomb is refused
  //    here, before anything is decoded.
  if (meta.width * meta.height > MAX_INPUT_PIXELS) {
    throw new ImageRejectedError('too many pixels');
  }

  // 3. Upright first (EXIF orientation 5-8 = turned 90°), then sharp writes
  //    WebP WITHOUT metadata by default: no EXIF, no GPS, no camera model.
  //    limitInputPixels again, in case a file lies in its header.
  //    failOn 'error': a broken (cut) file is refused, not half-decoded.
  const upright = sharp(input, {
    limitInputPixels: MAX_INPUT_PIXELS,
    failOn: 'error',
  }).rotate();
  const turned = (meta.orientation ?? 1) >= 5;
  const width = turned ? meta.height : meta.width;
  const height = turned ? meta.width : meta.height;

  try {
    const entries = await Promise.all(
      (Object.keys(widths) as ImageSizeName[]).map(
        async (size) =>
          [
            size,
            await upright
              .clone()
              // Never bigger than the original.
              .resize({ width: widths[size], withoutEnlargement: true })
              .webp({ quality: WEBP_QUALITY })
              .toBuffer(),
          ] as const,
      ),
    );
    return {
      width,
      height,
      files: Object.fromEntries(entries) as Record<ImageSizeName, Buffer>,
    };
  } catch (error) {
    // A file whose header looked fine but whose content is broken.
    throw new ImageRejectedError(
      `broken image: ${(error as Error).message.split('\n')[0]}`,
    );
  }
}
