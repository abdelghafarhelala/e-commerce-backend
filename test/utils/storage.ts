import { Model, Types } from 'mongoose';
import { imageKeys } from '../../src/uploads/upload-keys';
import type { UploadPurpose } from '../../src/uploads/upload-state';

/**
 * Tests write and delete files. Like the `_test` database rule, they may
 * only ever touch a bucket whose name ends in `-test`.
 */
export function assertTestBucket(bucket: string | undefined): void {
  if (!bucket?.endsWith('-test')) {
    throw new Error(`Refusing to run tests against bucket "${bucket}"`);
  }
}

/**
 * A `ready` upload, written straight to the database (no file, no job), for
 * tests about USING images (Step 5). The image job has its own tests.
 */
export async function readyUpload(
  getModel: <T>(name: string) => Model<T>,
  {
    purpose = 'product-image',
    status = 'ready',
    width = 1200,
    height = 1600,
  }: {
    purpose?: string;
    status?: string;
    width?: number;
    height?: number;
  } = {},
): Promise<string> {
  const _id = new Types.ObjectId();
  const id = _id.toString();
  await getModel('Upload').create({
    _id,
    purpose,
    uploadedBy: new Types.ObjectId(),
    declaredType: 'image/jpeg',
    declaredSize: 1000,
    status,
    ...(status === 'ready' && {
      width,
      height,
      sizes: imageKeys(id, purpose as UploadPurpose),
    }),
  });
  return id;
}

/** The public links the API should give for a ready upload. */
export const imageUrls = (id: string) => {
  const base = `http://localhost:9000/ecommerce-test/images/${id}`;
  return {
    small: `${base}/200.webp`,
    medium: `${base}/600.webp`,
    large: `${base}/1200.webp`,
  };
};

export const bannerImageUrls = (id: string) => {
  const base = `http://localhost:9000/ecommerce-test/images/${id}`;
  return {
    small: `${base}/480.webp`,
    medium: `${base}/1000.webp`,
    large: `${base}/2000.webp`,
  };
};
