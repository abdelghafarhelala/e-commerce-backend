import { InjectQueue } from '@nestjs/bullmq';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Queue } from 'bullmq';
import { Connection, Model, Types } from 'mongoose';
import { ApiException } from '../common/errors/api-exception';
import { TooManyRequestsException } from '../common/errors/too-many-requests.exception';
import { RateLimiterService } from '../common/rate-limit/rate-limiter.service';
import { RATE_LIMITS } from '../common/rate-limit/rate-limits';
import { EVENTS_QUEUE } from '../jobs/queues';
import { User, UserDocument } from '../users/schemas/user.schema';
import { OneTimeTokensService } from './one-time-tokens.service';
import { TokenPurpose } from './schemas/one-time-token.schema';

/** A verification link works for a day. */
const LINK_MINUTES = 24 * 60;

export const EMAIL_VERIFICATION_REQUESTED = 'auth.email_verification_requested';

const invalidLink = () =>
  new ApiException(
    HttpStatus.BAD_REQUEST,
    'VERIFY_TOKEN_INVALID',
    'This link is invalid or has expired. Ask for a new one.',
  );

/**
 * "Do you own this email?" Same idea as password reset: a one-time link,
 * only its hash stored. register() asks for the first link through the
 * outbox (same transaction as the new user); the worker sends it.
 */
@Injectable()
export class EmailVerificationService {
  private readonly verifyUrl: string;

  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectQueue(EVENTS_QUEUE) private readonly events: Queue,
    private readonly tokens: OneTimeTokensService,
    private readonly rateLimiter: RateLimiterService,
    config: ConfigService,
  ) {
    this.verifyUrl = config.getOrThrow<string>('EMAIL_VERIFY_URL');
  }

  /**
   * Worker side: creates the link for the user's CURRENT email. Returns null
   * when there's nothing to send (user gone, or already verified). The token
   * lives only in this process and in the email.
   */
  async issue(
    userId: string,
  ): Promise<{ to: string; name: string; verifyUrl: string } | null> {
    const user = await this.userModel.findById(userId).lean().exec();
    if (!user || user.emailVerifiedAt) {
      return null;
    }
    const token = await this.tokens.issue(
      user._id,
      TokenPurpose.EmailVerification,
      LINK_MINUTES,
      user.email,
    );
    const url = new URL(this.verifyUrl);
    url.searchParams.set('token', token);
    return { to: user.email, name: user.name, verifyUrl: url.toString() };
  }

  /** POST /auth/verify-email: uses the link. */
  async verify(token: string): Promise<{ emailVerifiedAt: Date }> {
    return this.connection.transaction(async (session) => {
      const link = await this.tokens.consume(
        token,
        TokenPurpose.EmailVerification,
        session,
      );
      if (!link) {
        throw invalidLink();
      }
      // Only if the email is still the one the link was sent to: after a
      // change of address, an old link proves nothing about the new one.
      const emailVerifiedAt = new Date();
      const user = await this.userModel
        .findOneAndUpdate(
          { _id: link.user, email: link.email },
          { emailVerifiedAt },
          { session, returnDocument: 'after' },
        )
        .exec();
      if (!user) {
        throw invalidLink(); // rolls back: the link isn't marked used
      }
      return { emailVerifiedAt };
    });
  }

  /** POST /auth/verify-email/resend (logged in). */
  async resend(userId: string): Promise<void> {
    const { limit, seconds } = RATE_LIMITS.verifyEmailResend;
    const hit = await this.rateLimiter.consume(
      'verify-resend',
      userId,
      limit,
      seconds,
    );
    if (!hit.allowed) {
      throw new TooManyRequestsException(hit.retryAfter);
    }
    const user = await this.userModel
      .findById(new Types.ObjectId(userId))
      .lean()
      .exec();
    if (user?.emailVerifiedAt) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        'EMAIL_ALREADY_VERIFIED',
        'This email is already verified',
      );
    }
    // Queued directly (no outbox): nothing changes in the database here.
    await this.events.add(
      EMAIL_VERIFICATION_REQUESTED,
      { userId },
      { removeOnComplete: true, removeOnFail: { age: 24 * 3600 } },
    );
  }
}
