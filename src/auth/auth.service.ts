import { HttpStatus, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import bcrypt from 'bcrypt';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { ApiException } from '../common/errors/api-exception';
import { TooManyRequestsException } from '../common/errors/too-many-requests.exception';
import { RateLimiterService } from '../common/rate-limit/rate-limiter.service';
import { RATE_LIMITS } from '../common/rate-limit/rate-limits';
import { OutboxService } from '../outbox/outbox.service';
import { AccessRevocationService } from './access-revocation.service';
import { EMAIL_VERIFICATION_REQUESTED } from './email-verification.service';
import type { AccessTokenPayload } from './strategies/jwt.strategy';
import { Role } from '../users/enums/role.enum';
import { SALT_ROUNDS, UserDocument } from '../users/schemas/user.schema';
import { UsersService } from '../users/users.service';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { Session, SessionDocument } from './schemas/session.schema';

/** Who is logging in: stored on the session so users can see their devices. */
export interface ClientInfo {
  userAgent?: string;
  ip?: string;
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** How long an answer that never arrived can be asked for again. */
const LOST_ANSWER_MS = 30_000;

@Injectable()
export class AuthService {
  private readonly refreshTtlMs: number;
  /**
   * A hash of a random password nobody knows, made once at startup. Unknown
   * emails are compared with it, so they take as long as real ones.
   */
  private readonly dummyHash = bcrypt.hash(
    randomBytes(16).toString('hex'),
    SALT_ROUNDS,
  );

  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    configService: ConfigService,
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(Session.name)
    private readonly sessionModel: Model<SessionDocument>,
    private readonly rateLimiter: RateLimiterService,
    private readonly outbox: OutboxService,
    private readonly revocations: AccessRevocationService,
  ) {
    this.refreshTtlMs =
      Number(configService.getOrThrow('REFRESH_TOKEN_TTL_DAYS')) * DAY_MS;
  }

  async register(registerDto: RegisterDto, client: ClientInfo) {
    // The user and "send the verification email" in ONE transaction (the
    // outbox): never a user without its email, never an email without a user.
    const user = await this.connection.transaction(async (session) => {
      // Defense in depth: even if RegisterDto changes one day, public sign-up
      // can only ever create a normal user, never an already-verified one.
      const created = await this.usersService.create(
        { ...registerDto, role: Role.User },
        session,
      );
      await this.outbox.add(
        EMAIL_VERIFICATION_REQUESTED,
        { userId: created.id },
        session,
      );
      return created;
    });
    return this.startSession(user, client);
  }

  /**
   * Wrong passwords are counted twice (decision 1): per IP + email (5 in
   * 15 min) and per email from anywhere (20 in an hour). Only failures count,
   * and nothing locks the account: the limit ends with its window.
   * Unknown emails are counted exactly like real ones.
   */
  async login(loginDto: LoginDto, client: ClientInfo) {
    const failures = this.loginFailureCounters(loginDto.email, client);
    const waits = await Promise.all(
      failures.map((f) => this.rateLimiter.blockedFor(f.name, f.id, f.limit)),
    );
    const wait = Math.max(...waits);
    if (wait > 0) {
      throw new TooManyRequestsException(wait);
    }

    const user = await this.usersService.findByEmail(loginDto.email);
    // ALWAYS run bcrypt (about 70 ms), even for an unknown email. Skipping it
    // made unknown emails answer in 3 ms instead of 74 ms: the clock told
    // attackers which emails have accounts, even with the same message.
    const passwordMatches = await bcrypt.compare(
      loginDto.password,
      user?.password ?? (await this.dummyHash),
    );
    if (!user?.password || !passwordMatches) {
      await Promise.all(
        failures.map((f) =>
          this.rateLimiter.consume(f.name, f.id, f.limit, f.seconds),
        ),
      );
      throw new UnauthorizedException('Invalid email or password');
    }
    // The right password: earlier typos from this device are forgiven. The
    // per-email counter stays (it may be an attack from other IPs).
    const [ipEmail] = failures;
    await this.rateLimiter.reset(ipEmail.name, ipEmail.id);
    return this.letIn(user, client);
  }

  /**
   * They proved who they are (a password, or Google). Only now: nobody else
   * learns that an account is blocked.
   */
  async letIn(user: UserDocument, client: ClientInfo) {
    if (user.blockedAt) {
      throw new ApiException(
        HttpStatus.FORBIDDEN,
        'ACCOUNT_BLOCKED',
        'This account is blocked. Contact the shop.',
      );
    }
    return this.startSession(user, client);
  }

  /**
   * Rotation: the presented token is revoked and a new session (same family)
   * is issued, in ONE transaction.
   */
  async refresh(refreshToken: string, client: ClientInfo): Promise<TokenPair> {
    const tokenHash = this.hash(refreshToken);

    const rotated = await this.connection.transaction(async (session) => {
      const newId = new Types.ObjectId();
      // Atomic "use once": the condition (not revoked, not expired) and the
      // revoke happen in one operation. If 5 requests race with the same
      // token, exactly one matches. (Same idea as the inventory $inc fix.)
      const old =
        (await this.sessionModel
          .findOneAndUpdate(
            { tokenHash, revokedAt: null, expiresAt: { $gt: new Date() } },
            { revokedAt: new Date(), replacedBy: newId },
            { session },
          )
          .exec()) ?? (await this.answerAgain(tokenHash, newId, session));
      if (!old) {
        // Don't throw here: throwing would abort the transaction, and we
        // decide what to do (reuse detection) outside of it.
        return null;
      }
      const user = await this.usersService.findById(old.user, session);
      // Blocked: their sessions are revoked, except one made at that moment.
      if (!user || user.blockedAt) {
        return null;
      }
      return this.createSession(user, old.familyId, client, newId, session);
    });

    if (rotated) {
      return rotated;
    }

    await this.revokeFamilyIfReused(tokenHash);
    throw new UnauthorizedException('Invalid refresh token');
  }

  /**
   * The page was reloaded, or the signal was gone, before our answer arrived:
   * the device still has the old token, and must not be logged out for that.
   * We can tell: it's only seconds ago, and nobody has used the new token.
   * That one is revoked, so there is still one working token in a family.
   */
  private async answerAgain(
    tokenHash: string,
    newId: Types.ObjectId,
    session: ClientSession,
  ): Promise<SessionDocument | null> {
    const old = await this.sessionModel
      .findOne(
        {
          tokenHash,
          revokedAt: { $gt: new Date(Date.now() - LOST_ANSWER_MS) },
          replacedBy: { $exists: true },
        },
        null,
        { session },
      )
      .exec();
    if (!old) return null;
    const unused = await this.sessionModel
      .findOneAndUpdate(
        { _id: old.replacedBy, revokedAt: null },
        { revokedAt: new Date(), replacedBy: newId },
        { session },
      )
      .exec();
    if (!unused) return null;
    await this.sessionModel
      .updateOne({ _id: old._id }, { replacedBy: newId }, { session })
      .exec();
    return old;
  }

  async logout(sessionId: string, userId: string): Promise<void> {
    await this.endLogin({ _id: sessionId, user: userId });
  }

  /** A web logout: the cookie's token says which session to end. */
  async logoutByRefreshToken(refreshToken: string): Promise<void> {
    await this.endLogin({ tokenHash: this.hash(refreshToken) });
  }

  /**
   * The whole family: after a lost answer, the session that this device knows
   * is not the one that still works.
   */
  private async endLogin(
    which: { _id: string; user: string } | { tokenHash: string },
  ): Promise<void> {
    const known = await this.sessionModel.findOne(which).exec();
    if (known) await this.revokeFamily(known.familyId);
  }

  /** Every device: refresh tokens (sessions) AND access tokens already out. */
  async logoutAll(userId: string): Promise<void> {
    await this.sessionModel
      .updateMany({ user: userId, revokedAt: null }, { revokedAt: new Date() })
      .exec();
    await this.revocations.revokeTokensIssuedBefore(userId);
  }

  async listSessions(userId: string, currentSessionId: string) {
    const sessions = await this.sessionModel
      .find({ user: userId, revokedAt: null, expiresAt: { $gt: new Date() } })
      .sort({ createdAt: -1 })
      .exec();
    return sessions.map((s) => ({
      ...s.toJSON(),
      current: s.id === currentSessionId,
    }));
  }

  // ---------------------------------------------------------------------------

  /** Hashed ids: no email addresses in Redis keys. */
  private loginFailureCounters(email: string, client: ClientInfo) {
    const normalized = email.trim().toLowerCase();
    return [
      {
        name: 'login-fail-ip-email',
        id: this.hash(`${client.ip ?? 'unknown'}|${normalized}`),
        ...RATE_LIMITS.loginFailuresIpEmail,
      },
      {
        name: 'login-fail-email',
        id: this.hash(normalized),
        ...RATE_LIMITS.loginFailuresEmail,
      },
    ];
  }

  private async startSession(user: UserDocument, client: ClientInfo) {
    const tokens = await this.createSession(user, randomUUID(), client);
    return { ...tokens, user: user.toJSON() };
  }

  private async createSession(
    user: UserDocument,
    familyId: string,
    client: ClientInfo,
    id = new Types.ObjectId(),
    session?: ClientSession,
  ): Promise<TokenPair> {
    const refreshToken = randomBytes(32).toString('base64url');
    const [doc] = await this.sessionModel.create(
      [
        {
          _id: id,
          user: user._id,
          tokenHash: this.hash(refreshToken),
          familyId,
          userAgent: client.userAgent,
          ip: client.ip,
          expiresAt: new Date(Date.now() + this.refreshTtlMs),
        },
      ],
      { session },
    );

    const accessToken = await this.jwtService.signAsync({
      sub: user.id,
      email: user.email,
      role: user.role,
      sid: doc.id,
      iatMs: Date.now(),
    } satisfies AccessTokenPayload);
    return { accessToken, refreshToken };
  }

  /**
   * A token that exists but is already revoked was used twice. Either the
   * real user or a thief is replaying it; we can't tell which, so we revoke
   * the whole family and both must log in again.
   */
  private async revokeFamilyIfReused(tokenHash: string): Promise<void> {
    const existing = await this.sessionModel
      .findOne({ tokenHash, revokedAt: { $ne: null } })
      .exec();
    if (existing) await this.revokeFamily(existing.familyId);
  }

  private async revokeFamily(familyId: string): Promise<void> {
    await this.sessionModel
      .updateMany({ familyId, revokedAt: null }, { revokedAt: new Date() })
      .exec();
  }

  private hash(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }
}
