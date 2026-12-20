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

  @Prop({ required: true, trim: true })
  phone!: string;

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
    required: true,
  })
  gender!: Gender;

  @Prop({ required: true, select: false })
  password!: string;

  /**
   * When the user proved they own `email` (clicked the link). null = not yet.
   * Cleared when the email changes. Checkout needs it (Phase 8, decision 2).
   */
  @Prop({ type: Date, default: null })
  emailVerifiedAt!: Date | null;
}

export const UserSchema = SchemaFactory.createForClass(User);

UserSchema.pre('save', async function () {
  if (!this.isModified('password')) {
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
