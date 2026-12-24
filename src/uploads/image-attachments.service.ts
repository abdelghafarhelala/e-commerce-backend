import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { ApiException } from '../common/errors/api-exception';
import type { ImageSetItem } from './image-set';
import { Upload, UploadAttachment } from './schemas/upload.schema';
import { UploadPurpose, UploadStatus } from './upload-state';
import { UploadsService } from './uploads.service';

export type ImageOwnerKind = UploadAttachment['kind'];

/** What may use which kind of upload. */
const PURPOSE_OF: Record<ImageOwnerKind, UploadPurpose> = {
  product: UploadPurpose.ProductImage,
  variant: UploadPurpose.ProductImage,
  category: UploadPurpose.CategoryImage,
  banner: UploadPurpose.BannerImage,
};

/**
 * Step 5: products, variants and categories use uploads by id.
 * Always called INSIDE the transaction that saves the owner: if the save
 * fails, the claim is rolled back too, and the other way round.
 *
 * Rule: one image, one owner. That makes cleanup (Step 7) simple: an image
 * is used if and only if `attachedTo` is set (or an order shows it). Only the
 * sample data breaks it, so the cleanup also looks at what is really shown.
 */
@Injectable()
export class ImageAttachmentsService {
  constructor(
    @InjectModel(Upload.name) private readonly uploads: Model<Upload>,
    private readonly uploadsService: UploadsService,
  ) {}

  /**
   * Makes `ids` (in this order) the images of the owner: checks them,
   * claims them, and frees the owner's images that are not in the list any
   * more. Returns their public links, in the same order.
   *
   * `shown`: what the owner shows now, read in the same transaction. Those may
   * stay, even when another owner has them: the sample data shares pictures.
   * Only a NEW use of somebody else's image is refused.
   */
  async replace(
    kind: ImageOwnerKind,
    ownerId: Types.ObjectId,
    ids: string[],
    session: ClientSession,
    shown: Types.ObjectId[],
  ): Promise<ImageSetItem[]> {
    const owner = { kind, id: ownerId };
    const objectIds = ids.map((id) => new Types.ObjectId(id));
    const found = await this.uploads
      .find({ _id: { $in: objectIds } })
      .session(session)
      .lean();
    const byId = new Map(found.map((u) => [u._id.toString(), u]));

    // Clear answers first: what's wrong, and with which ids.
    const notReady = ids.filter(
      (id) => byId.get(id)?.status !== UploadStatus.Ready,
    );
    if (notReady.length) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        'IMAGE_NOT_READY',
        'Some images are not ready uploads (wait for status "ready")',
        { imageIds: notReady },
      );
    }
    const wrongPurpose = ids.filter(
      (id) => byId.get(id)!.purpose !== PURPOSE_OF[kind],
    );
    if (wrongPurpose.length) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        'IMAGE_WRONG_PURPOSE',
        `Some images were not uploaded as ${PURPOSE_OF[kind]}`,
        { imageIds: wrongPurpose },
      );
    }
    const ofOthers = ids.filter((id) => {
      const at = byId.get(id)!.attachedTo;
      return at && !(at.kind === kind && at.id.equals(ownerId));
    });
    const inUse = ofOthers.filter((id) => !shown.some((s) => s.equals(id)));
    if (inUse.length) {
      throw this.inUse(inUse);
    }

    // Claim: ONE update whose filter repeats the rules. If another request
    // claimed one of them since we read it, fewer match: 409, and the
    // transaction (with this owner's save) is rolled back.
    const toClaim = objectIds.filter((id) => !ofOthers.includes(id.toString()));
    const claimed = await this.uploads.updateMany(
      {
        _id: { $in: toClaim },
        status: UploadStatus.Ready,
        $or: [
          { attachedTo: null },
          { 'attachedTo.kind': kind, 'attachedTo.id': ownerId },
        ],
      },
      { $set: { attachedTo: owner, orphanedAt: null } },
      { session },
    );
    if (claimed.matchedCount !== toClaim.length) {
      throw this.inUse(ids);
    }
    await this.freeAllBut(kind, [ownerId], objectIds, session);

    return ids.map((id) => {
      const upload = byId.get(id)!;
      return {
        ...this.uploadsService.urls(upload.sizes!),
        width: upload.width!,
        height: upload.height!,
      };
    });
  }

  /** The owners are deleted: their images become orphan candidates (Step 7). */
  async freeAll(
    kind: ImageOwnerKind,
    ownerIds: Types.ObjectId[],
    session: ClientSession,
  ): Promise<void> {
    await this.freeAllBut(kind, ownerIds, [], session);
  }

  private async freeAllBut(
    kind: ImageOwnerKind,
    ownerIds: Types.ObjectId[],
    keep: Types.ObjectId[],
    session: ClientSession,
  ): Promise<void> {
    if (!ownerIds.length) {
      return;
    }
    await this.uploads.updateMany(
      {
        'attachedTo.kind': kind,
        'attachedTo.id': { $in: ownerIds },
        _id: { $nin: keep },
      },
      { $set: { attachedTo: null } },
      { session },
    );
  }

  private inUse(imageIds: string[]) {
    return new ApiException(
      HttpStatus.CONFLICT,
      'IMAGE_IN_USE',
      'Some images are already used somewhere else (one image, one owner)',
      { imageIds },
    );
  }
}
