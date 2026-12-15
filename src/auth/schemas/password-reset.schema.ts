import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import { User } from '../../users/schemas/user.schema';

export type PasswordResetDocument = HydratedDocument<PasswordReset>;

/**
 * A reset link. Only the SHA-256 of the token is stored (like refresh
 * tokens): a database leak gives no working links. Plain SHA-256 is enough
 * here because the token is 32 random bytes, not a guessable password.
 */
@Schema({ timestamps: true, collection: 'password_resets' })
export class PasswordReset {
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: User.name,
    required: true,
    index: true,
  })
  user!: Types.ObjectId;

  @Prop({ required: true, unique: true })
  tokenHash!: string;

  @Prop({ type: Date, required: true })
  expiresAt!: Date;

  @Prop({ type: Date, default: null })
  usedAt!: Date | null;
}

export const PasswordResetSchema = SchemaFactory.createForClass(PasswordReset);
// MongoDB deletes expired links by itself (TTL index, checked every ~60s).
PasswordResetSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
