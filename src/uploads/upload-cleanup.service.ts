import { AuditService } from '../audit/audit.service';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Banner } from '../banners/schemas/banner.schema';
import { Category } from '../categories/schemas/category.schema';
import { FILE_STORAGE, type FileStorage } from '../files/file-storage';
import { Order } from '../orders/schemas/order.schema';
import { ProductVariant } from '../products/schemas/product-variant.schema';
import { Product } from '../products/schemas/product.schema';
import { Upload } from './schemas/upload.schema';
import { imageKeys, incomingKey } from './upload-keys';
import { UploadStatus } from './upload-state';

const DAY = 24 * 3600_000;
/** A ready upload nobody attached: the admin may still be filling the form. */
const UNATTACHED_GRACE_MS = 1 * DAY;
/** Pending (the app never said "done"): the same 1 day as the bucket rule. */
const PENDING_EXPIRY_MS = 1 * DAY;
/** Marked → deleted. Long enough for a "would delete X" log to be noticed. */
const SWEEP_AFTER_MS = 7 * DAY;
const BATCH = 500;

export interface CleanupResult {
  dryRun: boolean;
  /** pending for more than a day → expired */
  expired: number;
  /** unused → orphanedAt set (or, in a dry run, would be) */
  marked: number;
  /** marked, but used again → orphanedAt cleared */
  unmarked: number;
  /** marked 7+ days ago, still unused → files and document deleted */
  deleted: number;
  /** "free" in the uploads collection, but a product, variant or category
   *  still shows it: a write path forgot to claim it (logged as a warning) */
  keptInUse: number;
  /** only old orders still show it: normal, kept forever */
  keptByOrder: number;
  /** rejected / expired documents (no public files) older than 7 days */
  forgotten: number;
}

/**
 * Step 7: deletes files nobody uses, and never one that is still shown.
 * Deleting a photo still on a product (or in an old order) is much worse
 * than keeping an extra one, so: mark first, sweep 7 days later, and check
 * EVERY place that can show an image, both times.
 *
 * Runs every night (`clean-uploads`); safe to run twice; `dryRun` only counts.
 */
@Injectable()
export class UploadCleanupService {
  private readonly logger = new Logger(UploadCleanupService.name);

  constructor(
    @InjectModel(Upload.name) private readonly uploads: Model<Upload>,
    @InjectModel(Product.name) private readonly products: Model<Product>,
    @InjectModel(ProductVariant.name)
    private readonly variants: Model<ProductVariant>,
    @InjectModel(Category.name) private readonly categories: Model<Category>,
    @InjectModel(Banner.name) private readonly banners: Model<Banner>,
    @InjectModel(Order.name) private readonly orders: Model<Order>,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    private readonly audit: AuditService,
  ) {}

  async run({
    now = new Date(),
    dryRun = false,
  }: { now?: Date; dryRun?: boolean } = {}): Promise<CleanupResult> {
    const result: CleanupResult = {
      dryRun,
      expired: 0,
      marked: 0,
      unmarked: 0,
      deleted: 0,
      keptInUse: 0,
      keptByOrder: 0,
      forgotten: 0,
    };
    await this.expirePending(now, result);
    await this.unmarkAttached(result);
    await this.mark(now, result);
    await this.sweep(now, result);
    await this.forget(now, result);
    this.logger.log(`clean-uploads ${JSON.stringify(result)}`);
    // After the run (files on storage aren't in a transaction): what it did.
    // From an admin's POST, the admin; from the nightly job, "system".
    await this.audit.record(
      {
        action: 'upload.cleanup',
        target: { kind: 'uploads', id: 'cleanup' },
        changes: { ...result },
      },
      null,
    );
    return result;
  }

  /** The app never said "done". The bucket rule deletes the file itself. */
  private async expirePending(now: Date, result: CleanupResult) {
    const filter = {
      status: UploadStatus.Pending,
      createdAt: { $lt: new Date(now.getTime() - PENDING_EXPIRY_MS) },
    };
    result.expired = result.dryRun
      ? await this.uploads.countDocuments(filter)
      : (
          await this.uploads.updateMany(filter, {
            $set: { status: UploadStatus.Expired },
          })
        ).modifiedCount;
  }

  /** Safety net: attaching already clears orphanedAt. */
  private async unmarkAttached(result: CleanupResult) {
    const filter = { orphanedAt: { $ne: null }, attachedTo: { $ne: null } };
    result.unmarked += result.dryRun
      ? await this.uploads.countDocuments(filter)
      : (await this.uploads.updateMany(filter, { $set: { orphanedAt: null } }))
          .modifiedCount;
  }

  /** Ready, free, and older than the grace period: check, then mark. */
  private async mark(now: Date, result: CleanupResult) {
    const filter = {
      status: UploadStatus.Ready,
      attachedTo: null,
      orphanedAt: null,
      createdAt: { $lt: new Date(now.getTime() - UNATTACHED_GRACE_MS) },
    };
    for await (const ids of this.batches(filter)) {
      const used = await this.usedAmong(ids, result);
      const unused = ids.filter((id) => !used.has(id.toString()));
      if (!unused.length) {
        continue;
      }
      if (result.dryRun) {
        result.marked += unused.length;
        continue;
      }
      // The filter again: if it was attached a moment ago, it's skipped.
      const res = await this.uploads.updateMany(
        { _id: { $in: unused }, attachedTo: null, orphanedAt: null },
        { $set: { orphanedAt: now } },
      );
      result.marked += res.modifiedCount;
    }
  }

  /** Marked 7+ days ago: check AGAIN, then delete. */
  private async sweep(now: Date, result: CleanupResult) {
    const cutoff = new Date(now.getTime() - SWEEP_AFTER_MS);
    const filter = { orphanedAt: { $lte: cutoff }, attachedTo: null };
    for await (const ids of this.batches(filter)) {
      const used = await this.usedAmong(ids, result);
      if (used.size && !result.dryRun) {
        await this.uploads.updateMany(
          { _id: { $in: [...used].map((id) => new Types.ObjectId(id)) } },
          { $set: { orphanedAt: null } },
        );
        result.unmarked += used.size;
      }
      for (const id of ids.filter((i) => !used.has(i.toString()))) {
        if (result.dryRun) {
          this.logger.log(`would delete upload ${id.toString()}`);
          result.deleted++;
          continue;
        }
        // The DOCUMENT first, in one atomic step with the "still free?"
        // check: from now on nobody can attach it (unknown id → 400).
        // Then the files. A crash in between leaves 3 files with no
        // document: wasted bytes, never a broken picture.
        const gone = await this.uploads.findOneAndDelete({
          _id: id,
          attachedTo: null,
          orphanedAt: { $lte: cutoff },
        });
        if (!gone) {
          continue; // attached a moment ago
        }
        const key = id.toString();
        await this.storage.delete([
          // Always derived from the id (upload-keys.ts), never stored data.
          ...Object.values(imageKeys(key, gone.purpose)),
          incomingKey(key),
        ]);
        this.logger.log(
          `deleted upload ${key} (orphan since ${cutoff.toISOString()} or before)`,
        );
        result.deleted++;
      }
    }
  }

  /** Rejected / expired: no public files, the document is all that's left. */
  private async forget(now: Date, result: CleanupResult) {
    const filter = {
      status: { $in: [UploadStatus.Rejected, UploadStatus.Expired] },
      updatedAt: { $lt: new Date(now.getTime() - SWEEP_AFTER_MS) },
    };
    result.forgotten = result.dryRun
      ? await this.uploads.countDocuments(filter)
      : (await this.uploads.deleteMany(filter)).deletedCount;
  }

  /**
   * Which of these uploads does ANYTHING still show? Asks every place an
   * image can appear, each with an index: products, variants, categories,
   * banners (a few, so no index), and orders (an old order keeps showing what was bought).
   */
  private async usedAmong(
    ids: Types.ObjectId[],
    result: CleanupResult,
  ): Promise<Set<string>> {
    const [products, variants, categories, banners, orders] = await Promise.all(
      [
        this.products.find({ imageIds: { $in: ids } }, { imageIds: 1 }).lean(),
        this.variants.find({ imageIds: { $in: ids } }, { imageIds: 1 }).lean(),
        this.categories.find({ imageId: { $in: ids } }, { imageId: 1 }).lean(),
        this.banners
          .find(
            { $or: [{ imageId: { $in: ids } }, { wideImageId: { $in: ids } }] },
            { imageId: 1, wideImageId: 1 },
          )
          .lean(),
        this.orders
          .find({ 'items.imageId': { $in: ids } }, { 'items.imageId': 1 })
          .lean(),
      ],
    );
    const wanted = new Set(ids.map((id) => id.toString()));
    const collect = (set: Set<string>) => (id?: Types.ObjectId | null) => {
      if (id && wanted.has(id.toString())) {
        set.add(id.toString());
      }
    };
    const catalog = new Set<string>();
    products.forEach((p) => p.imageIds.forEach(collect(catalog)));
    variants.forEach((v) => v.imageIds.forEach(collect(catalog)));
    categories.forEach((c) => collect(catalog)(c.imageId));
    banners.forEach((b) =>
      [b.imageId, b.wideImageId].forEach(collect(catalog)),
    );
    const used = new Set(catalog);
    orders.forEach((o) => o.items.forEach((i) => collect(used)(i.imageId)));

    // These uploads all say "free" (attachedTo null). Kept by an old order:
    // normal. Shown by the catalog: a write path forgot to claim it.
    result.keptByOrder += used.size - catalog.size;
    if (catalog.size) {
      result.keptInUse += catalog.size;
      this.logger.warn(
        `kept ${catalog.size} upload(s) that say "free" but are still shown: ${[...catalog].slice(0, 10).join(', ')}`,
      );
    }
    return used;
  }

  /** Ids matching `filter`, BATCH at a time, in _id order (stable paging). */
  private async *batches(
    filter: Record<string, unknown>,
  ): AsyncGenerator<Types.ObjectId[]> {
    let after: Types.ObjectId | null = null;
    for (;;) {
      const page: { _id: Types.ObjectId }[] = await this.uploads
        .find(after ? { ...filter, _id: { $gt: after } } : filter, { _id: 1 })
        .sort({ _id: 1 })
        .limit(BATCH)
        .lean();
      if (!page.length) {
        return;
      }
      yield page.map((u) => u._id);
      after = page[page.length - 1]._id;
    }
  }
}
