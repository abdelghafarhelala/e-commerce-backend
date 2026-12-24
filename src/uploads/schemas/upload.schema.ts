import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import type { ImageKeys } from '../upload-keys';
import { UploadPurpose, UploadStatus } from '../upload-state';

export type UploadDocument = HydratedDocument<Upload>;

/** Where an image is used (Step 5). One image, one owner. */
export interface UploadAttachment {
  kind: 'product' | 'variant' | 'category' | 'banner';
  id: Types.ObjectId;
}

/**
 * Every file we know about. The document exists BEFORE the file: that's
 * how we know which files are ours, who sent them, and if they're used.
 * Its _id is also the file's name in the bucket (see upload-keys.ts).
 */
@Schema({
  timestamps: true,
  collection: 'uploads',
  toJSON: {
    virtuals: true,
    versionKey: false,
    transform: (_doc, ret: Record<string, unknown>) => {
      delete ret._id;
      return ret;
    },
  },
  toObject: { virtuals: true },
})
export class Upload {
  @Prop({ type: String, enum: UploadPurpose, required: true })
  purpose!: UploadPurpose;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  uploadedBy!: Types.ObjectId;

  /** What the app SAID. Never trusted: the job checks the real content. */
  @Prop({ required: true })
  declaredType!: string;

  /** In bytes. The upload link only accepts exactly this size. */
  @Prop({ required: true, min: 1 })
  declaredSize!: number;

  @Prop({ type: String, enum: UploadStatus, default: UploadStatus.Pending })
  status!: UploadStatus;

  /** The keys of the WebP copies, once ready. */
  @Prop({
    type: { small: String, medium: String, large: String, _id: false },
    default: null,
  })
  sizes!: ImageKeys | null;

  /** Of the original, after rotation (Step 4). */
  @Prop({ type: Number, default: null })
  width!: number | null;

  @Prop({ type: Number, default: null })
  height!: number | null;

  @Prop({
    type: {
      kind: {
        type: String,
        enum: ['product', 'variant', 'category', 'banner'],
      },
      id: MongooseSchema.Types.ObjectId,
      _id: false,
    },
    default: null,
  })
  attachedTo!: UploadAttachment | null;

  @Prop({ type: String, default: null })
  rejectedReason!: string | null;

  /** Set when nothing uses the file any more (Step 7). */
  @Prop({ type: Date, default: null })
  orphanedAt!: Date | null;

  createdAt!: Date;
  updatedAt!: Date;
}

export const UploadSchema = SchemaFactory.createForClass(Upload);
// Cleanup (Step 7): pending/ready uploads by age, then the marked ones.
UploadSchema.index({ status: 1, createdAt: 1 });
UploadSchema.index({ orphanedAt: 1 });
// Every product/variant/category save frees its old images by owner.
UploadSchema.index({ 'attachedTo.kind': 1, 'attachedTo.id': 1 });
