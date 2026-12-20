import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import { User } from '../../users/schemas/user.schema';

export type OneTimeTokenDocument = HydratedDocument<OneTimeToken>;

/** What a token is FOR: a reset token can never verify an email. */
export enum TokenPurpose {
  PasswordReset = 'password_reset',
  EmailVerification = 'email_verification',
}

/**
 * A link sent by email (password reset, email verification). Only the
 * SHA-256 of the token is stored (like refresh tokens): a database leak gives
 * no working links. Plain SHA-256 is enough because the token is 32 random
 * bytes, not a guessable password.
 */
@Schema({ timestamps: true, collection: 'one_time_tokens' })
export class OneTimeToken {
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: User.name,
    required: true,
  })
  user!: Types.ObjectId;

  @Prop({ type: String, enum: TokenPurpose, required: true })
  purpose!: TokenPurpose;

  @Prop({ required: true, unique: true })
  tokenHash!: string;

  /**
   * Email verification: the address the link was SENT to. If the user's
   * email changes later, this link must not verify the new address.
   */
  @Prop({ type: String, default: null })
  email!: string | null;

  @Prop({ type: Date, required: true })
  expiresAt!: Date;

  @Prop({ type: Date, default: null })
  usedAt!: Date | null;
}

export const OneTimeTokenSchema = SchemaFactory.createForClass(OneTimeToken);
// "This user's unused links of this purpose" (asking again cancels them).
OneTimeTokenSchema.index({ user: 1, purpose: 1 });
// MongoDB deletes expired links by itself (TTL index, checked every ~60s).
OneTimeTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
