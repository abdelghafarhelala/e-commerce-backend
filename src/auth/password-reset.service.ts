import { InjectQueue } from '@nestjs/bullmq';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Queue } from 'bullmq';
import { createHash } from 'node:crypto';
import { Connection, Model } from 'mongoose';
import { ApiException } from '../common/errors/api-exception';
import { TooManyRequestsException } from '../common/errors/too-many-requests.exception';
import { RateLimiterService } from '../common/rate-limit/rate-limiter.service';
import { RATE_LIMITS } from '../common/rate-limit/rate-limits';
import { assertStrongPassword } from './password-policy';
import { EVENTS_QUEUE } from '../jobs/queues';
import { OutboxService } from '../outbox/outbox.service';
import { User, UserDocument, NOT_DELETED } from '../users/schemas/user.schema';
import { AccessRevocationService } from './access-revocation.service';
import { OneTimeTokensService } from './one-time-tokens.service';
import { TokenPurpose } from './schemas/one-time-token.schema';
import { Session, SessionDocument } from './schemas/session.schema';

const LINK_MINUTES = 30;
const sha256 = (value: string) =>
  createHash('sha256').update(value).digest('hex');

@Injectable()
export class PasswordResetService {
  private readonly resetUrl: string;

  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly tokens: OneTimeTokensService,
    private readonly revocations: AccessRevocationService,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Session.name)
    private readonly sessionModel: Model<SessionDocument>,
    @InjectQueue(EVENTS_QUEUE) private readonly events: Queue,
    private readonly rateLimiter: RateLimiterService,
    private readonly outbox: OutboxService,
    config: ConfigService,
  ) {
    this.resetUrl = config.getOrThrow('PASSWORD_RESET_URL');
  }

  /**
   * API side. Does the SAME work whether the account exists or not (one
   * queue job), so neither the answer nor its timing reveals which emails
   * have accounts. The worker looks the user up.
   */
  async request(email: string, ip: string): Promise<void> {
    const { limit, seconds } = RATE_LIMITS.forgotPasswordIp;
    const perIp = await this.rateLimiter.consume(
      'reset-ip',
      ip,
      limit,
      seconds,
    );
    if (!perIp.allowed) {
      throw new TooManyRequestsException(perIp.retryAfter);
    }
    const normalized = email.trim().toLowerCase();
    // Over the per-address limit: answer as usual, just don't send.
    // (Hashed: no email addresses in Redis keys.)
    if (
      !(await this.rateLimiter.hit(
        'reset-email',
        sha256(normalized),
        RATE_LIMITS.forgotPasswordEmail.limit,
        RATE_LIMITS.forgotPasswordEmail.seconds,
      ))
    ) {
      return;
    }
    // Queued directly (no outbox): this request changes nothing in the
    // database, so there's no commit to stay consistent with.
    await this.events.add(
      'auth.password_reset_requested',
      { email: normalized },
      { removeOnComplete: true, removeOnFail: { age: 24 * 3600 } },
    );
  }

  /**
   * Worker side: creates the link. Returns null for unknown emails. The
   * token exists only in this process and in the email: never in a queue
   * job, never in the database (only its hash).
   */
  async issue(
    email: string,
  ): Promise<{ to: string; name: string; resetUrl: string } | null> {
    const user = await this.userModel
      .findOne({ email, ...NOT_DELETED })
      .lean()
      .exec();
    if (!user) {
      return null;
    }
    // One valid link at a time: asking again cancels the older ones.
    const token = await this.tokens.issue(
      user._id,
      TokenPurpose.PasswordReset,
      LINK_MINUTES,
    );
    const url = new URL(this.resetUrl);
    url.searchParams.set('token', token);
    return { to: user.email, name: user.name, resetUrl: url.toString() };
  }

  /** Uses the link: new password, every session revoked, owner notified. */
  async reset(token: string, newPassword: string): Promise<void> {
    let revokeUserId: string | null = null;
    await this.connection.transaction(async (session) => {
      // Atomic "use once": check (unused, not expired) and use in one step.
      const link = await this.tokens.consume(
        token,
        TokenPurpose.PasswordReset,
        session,
      );
      if (!link) {
        throw new ApiException(
          HttpStatus.BAD_REQUEST,
          'RESET_TOKEN_INVALID',
          'This link is invalid or has expired. Request a new one.',
        );
      }
      const user = await this.userModel
        .findById(link.user)
        .session(session)
        .exec();
      if (!user) {
        throw new ApiException(
          HttpStatus.BAD_REQUEST,
          'RESET_TOKEN_INVALID',
          'This link is invalid or has expired. Request a new one.',
        );
      }
      // Throwing here rolls the transaction back: the link is NOT used up,
      // and the user can try again with a better password.
      assertStrongPassword(newPassword, user);
      user.password = newPassword; // hashed by the pre-save hook
      await user.save({ session });
      // Whoever knew the old password is logged out everywhere.
      await this.sessionModel.updateMany(
        { user: user._id, revokedAt: null },
        { revokedAt: new Date() },
        { session },
      );
      await this.tokens.cancel(user._id, TokenPurpose.PasswordReset, session);
      // Access tokens already out stop working too (Phase 8, Step 4).
      revokeUserId = user.id;
      await this.outbox.add(
        'auth.password_changed',
        { userId: user._id.toString() },
        session,
      );
    });
    // After the commit: if the transaction failed, nothing must change.
    if (revokeUserId) {
      await this.revocations.revokeTokensIssuedBefore(revokeUserId);
    }
  }
}
