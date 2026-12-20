import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash, randomBytes } from 'node:crypto';
import { ClientSession, Model, Types } from 'mongoose';
import {
  OneTimeToken,
  OneTimeTokenDocument,
  TokenPurpose,
} from './schemas/one-time-token.schema';

const sha256 = (value: string) =>
  createHash('sha256').update(value).digest('hex');

/**
 * Links sent by email that work ONCE, for ONE purpose, for a limited time.
 * Used by password reset (Phase 5) and email verification (Phase 8).
 * The token itself is returned once, to be put in the email, and never stored.
 */
@Injectable()
export class OneTimeTokensService {
  constructor(
    @InjectModel(OneTimeToken.name)
    private readonly tokens: Model<OneTimeTokenDocument>,
  ) {}

  /** A new link. Older unused links of the same purpose stop working. */
  async issue(
    userId: Types.ObjectId,
    purpose: TokenPurpose,
    minutes: number,
    email: string | null = null,
  ): Promise<string> {
    await this.tokens.deleteMany({ user: userId, purpose, usedAt: null });
    const token = randomBytes(32).toString('base64url');
    await this.tokens.create({
      user: userId,
      purpose,
      tokenHash: sha256(token),
      email,
      expiresAt: new Date(Date.now() + minutes * 60_000),
    });
    return token;
  }

  /**
   * Uses the link: "unused, not expired, right purpose" is checked and the
   * link marked used in ONE operation, so two requests racing with the same
   * token can't both win. Returns null when the link is no good.
   */
  async consume(
    token: string,
    purpose: TokenPurpose,
    session?: ClientSession,
  ): Promise<OneTimeTokenDocument | null> {
    return this.tokens
      .findOneAndUpdate(
        {
          tokenHash: sha256(token),
          purpose,
          usedAt: null,
          expiresAt: { $gt: new Date() },
        },
        { usedAt: new Date() },
        { session },
      )
      .exec();
  }

  /** Cancels a user's unused links of one purpose (e.g. after a reset). */
  async cancel(
    userId: Types.ObjectId,
    purpose: TokenPurpose,
    session?: ClientSession,
  ): Promise<void> {
    await this.tokens.deleteMany(
      { user: userId, purpose, usedAt: null },
      { session },
    );
  }
}
