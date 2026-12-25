import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import bcrypt from 'bcrypt';
import { HydratedDocument, UpdateQuery } from 'mongoose';
import { Gender } from '../enums/gender.enum';
import { Role } from '../enums/role.enum';

export type UserDocument = HydratedDocument<User>;

/** bcrypt cost: 2^10 rounds, about 70 ms per hash on an M1. */
export const SALT_ROUNDS = 10;

function hidePassword(
  _doc: unknown,
  ret: Record<string, unknown>,
): Record<string, unknown> {
  delete ret.password;
  delete ret.refreshTokenHash;
  delete ret.googleId;
  return ret;
}

@Schema({
  timestamps: true,
  toJSON: { virtuals: true, transform: hidePassword },
  toObject: { virtuals: true, transform: hidePassword },
})
export class User {
  @Prop({
    required: true,
    unique: true,
    lowercase: true,
    trim: true,
  })
  email!: string;

  /** null: they came with Google, which doesn't tell us one. */
  @Prop({ type: String, default: null, trim: true })
  phone!: string | null;

  @Prop({ required: true, trim: true })
  name!: string;

  @Prop({
    type: String,
    enum: Role,
    default: Role.User,
  })
  role!: Role;

  @Prop({
    type: String,
    enum: Gender,
  })
  gender?: Gender;

  /** Missing: they came with Google. "Forgot password" gives them one. */
  @Prop({ type: String, select: false })
  password?: string;

  /** Google's own id of this person, once they came with Google. */
  @Prop({ type: String })
  googleId?: string;

  /**
   * When the user proved they own `email` (clicked the link). null = not yet.
   * Cleared when the email changes. Checkout needs it (Phase 8, decision 2).
   */
  @Prop({ type: Date, default: null })
  emailVerifiedAt!: Date | null;

  /**
   * Phase 9, Step 4: a deleted user is NOT removed (orders, reviews and the
   * audit log point to them). The row stays, anonymized; the app treats it
   * as gone. Old rows have no field at all: `{ deletedAt: null }` matches
   * them too (null matches "missing" in a MongoDB query).
   */
  @Prop({ type: Date, default: null })
  deletedAt!: Date | null;

  /**
   * Since when an admin keeps them out: no login, no refresh. Everything they
   * have stays, and unblocking gives it back. null (or missing) = not blocked.
   */
  @Prop({ type: Date, default: null })
  blockedAt!: Date | null;
}

/** Every query for "real" users adds this (UsersService.notDeleted). */
export const NOT_DELETED = { deletedAt: null } as const;
export const DELETED_USER_NAME = 'Deleted user';

export const UserSchema = SchemaFactory.createForClass(User);

// The dashboard's list of users: newest or oldest first.
UserSchema.index({ createdAt: -1, _id: -1 });

// One Google account, one customer. Only rows that have one are in it.
UserSchema.index(
  { googleId: 1 },
  { unique: true, partialFilterExpression: { googleId: { $type: 'string' } } },
);

UserSchema.pre('save', async function () {
  if (!this.password || !this.isModified('password')) {
    return;
  }
  this.password = await bcrypt.hash(this.password, SALT_ROUNDS);
});

UserSchema.pre('findOneAndUpdate', async function () {
  const update = this.getUpdate() as UpdateQuery<User> | null;
  if (!update) {
    return;
  }
  const nextPassword =
    typeof update.password === 'string'
      ? update.password
      : typeof update.$set?.password === 'string'
        ? update.$set.password
        : undefined;
  if (!nextPassword) {
    return;
  }
  const hashed = await bcrypt.hash(nextPassword, SALT_ROUNDS);
  if (typeof update.password === 'string') {
    update.password = hashed;
  }
  if (update.$set && typeof update.$set.password === 'string') {
    update.$set.password = hashed;
  }
});
