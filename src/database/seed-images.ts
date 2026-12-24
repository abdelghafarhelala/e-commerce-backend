import { INestApplicationContext } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import sharp from 'sharp';
import { FILE_STORAGE, type FileStorage } from '../files/file-storage';
import { IMAGE_CACHE_CONTROL } from '../uploads/image.processor';
import { processImage } from '../uploads/image-processing';
import type { ImageSetItem } from '../uploads/image-set';
import { Upload } from '../uploads/schemas/upload.schema';
import { imageKeys, type ImageSizeName } from '../uploads/upload-keys';
import { UploadPurpose, UploadStatus } from '../uploads/upload-state';
import { UploadsService } from '../uploads/uploads.service';

/** Background colours of the sample pictures (one per picture, in turn). */
const COLORS = [
  ['#1e3a5f', '#4f86c6'],
  ['#5f1e3a', '#c64f86'],
  ['#1e5f3a', '#4fc686'],
  ['#5f4a1e', '#c6a04f'],
  ['#3a1e5f', '#864fc6'],
  ['#1e5a5f', '#4fbcc6'],
  ['#5f2a1e', '#c66a4f'],
  ['#2f2f2f', '#8a8a8a'],
];
const SIZE = 1200;

/**
 * Fixed ids: running the seed again writes the SAME keys in the bucket
 * (it replaces the files), so nothing is left behind. "5eed" = seed.
 * Product pictures: 5eed00000001000000000001, ...; categories: ...02...
 */
export function sampleImageId(
  purpose: `${UploadPurpose}`,
  index: number,
): Types.ObjectId {
  const kind = purpose === 'category-image' ? '2' : '1';
  return new Types.ObjectId(
    `5eed0000000${kind}${String(index + 1).padStart(12, '0')}`,
  );
}

/**
 * A sample "product photo", drawn locally (a gradient, a circle and a
 * number): no download, so the seed works offline and every developer gets
 * the same pictures. 1200x1200 JPEG, like a phone photo after cropping.
 */
async function samplePicture(index: number): Promise<Buffer> {
  const [from, to] = COLORS[index % COLORS.length];
  const radius = 220 + ((index * 70) % 200);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/>
  </linearGradient></defs>
  <rect width="100%" height="100%" fill="url(#g)"/>
  <circle cx="${SIZE / 2}" cy="${SIZE / 2}" r="${radius}" fill="#ffffff" fill-opacity="0.18"/>
  <text x="50%" y="54%" font-family="sans-serif" font-size="220" font-weight="bold"
        fill="#ffffff" text-anchor="middle">${index + 1}</text>
</svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 85 }).toBuffer();
}

export interface SeededImage {
  id: string;
  item: ImageSetItem;
}

/**
 * Makes `count` ready uploads through the SAME path as an admin's photo:
 * a JPEG → processImage (the image job's code) → 3 WebP sizes written with
 * the FileStorage port → an `uploads` document (status ready). Safe to run
 * again: same ids, same keys, the document is replaced.
 *
 * The documents are left FREE (attachedTo null): the seed attaches each to
 * one owner after creating the products / categories.
 */
export async function seedSampleImages(
  app: INestApplicationContext,
  {
    purpose,
    count,
    uploadedBy,
  }: {
    purpose: `${UploadPurpose}`;
    count: number;
    uploadedBy: Types.ObjectId;
  },
): Promise<SeededImage[]> {
  const storage = app.get<FileStorage>(FILE_STORAGE);
  const uploadsService = app.get(UploadsService);
  const uploads = app.get<Model<Upload>>(getModelToken(Upload.name));

  const seeded: SeededImage[] = [];
  for (let i = 0; i < count; i++) {
    const _id = sampleImageId(purpose, i);
    const id = _id.toString();
    const picture = await samplePicture(
      i + (purpose === 'category-image' ? 4 : 0),
    );
    const image = await processImage(picture);
    const keys = imageKeys(id, purpose as UploadPurpose);
    await Promise.all(
      (Object.keys(keys) as ImageSizeName[]).map((size) =>
        storage.write(
          keys[size],
          image.files[size],
          'image/webp',
          IMAGE_CACHE_CONTROL,
        ),
      ),
    );
    await uploads.replaceOne(
      { _id },
      {
        purpose,
        uploadedBy,
        declaredType: 'image/jpeg',
        declaredSize: picture.length,
        status: UploadStatus.Ready,
        sizes: keys,
        width: image.width,
        height: image.height,
        attachedTo: null,
        rejectedReason: null,
        orphanedAt: null,
      },
      { upsert: true },
    );
    seeded.push({
      id,
      item: {
        ...uploadsService.urls(keys),
        width: image.width,
        height: image.height,
      },
    });
  }
  return seeded;
}
