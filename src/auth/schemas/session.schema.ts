import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import { User } from '../../users/schemas/user.schema';

export type SessionDocument = HydratedDocument<Session>;

function hideTokenHash(
  _doc: unknown,
  ret: Record<string, unknown>,
): Record<string, unknown> {
  delete ret.tokenHash;
  return ret;
}

/**
 * One row per logged-in device. Each refresh ROTATES the session: the old row
 * is revoked and a new one is created in the same `familyId`.
 * If a revoked token is used again, the whole family is revoked (someone is
 * replaying a stolen token), unless its answer got lost: see AuthService.
 */
@Schema({
  timestamps: true,
  collection: 'sessions',
  toJSON: { virtuals: true, transform: hideTokenHash },
  toObject: { virtuals: true, transform: hideTokenHash },
})
export class Session {
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: User.name,
    required: true,
    index: true,
  })
  user!: Types.ObjectId;

  /**
   * SHA-256 of the refresh token (never the token itself).
   * A fast hash is fine here: the token is 32 random bytes, so it can't be
   * guessed (unlike passwords, which need slow bcrypt). And SHA-256 is
   * deterministic, so we can look the session up by hash.
   */
  @Prop({ required: true, unique: true, select: false })
  tokenHash!: string;

  /** All rotations of one login share a family. */
  @Prop({ required: true, index: true })
  familyId!: string;

  @Prop({ trim: true })
  userAgent?: string;

  @Prop({ trim: true })
  ip?: string;

  @Prop({ type: Date, default: null })
  revokedAt!: Date | null;

  /** Rotated: the session that took its place. Not set by a logout. */
  @Prop({ type: MongooseSchema.Types.ObjectId })
  replacedBy?: Types.ObjectId;

  @Prop({ type: Date, required: true })
  expiresAt!: Date;
}

export const SessionSchema = SchemaFactory.createForClass(Session);

// MongoDB deletes a session automatically once expiresAt has passed.
SessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
