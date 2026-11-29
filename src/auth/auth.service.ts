import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import bcrypt from 'bcrypt';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { ClientSession, Connection, Model } from 'mongoose';
import { Role } from '../users/enums/role.enum';
import { UserDocument } from '../users/schemas/user.schema';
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

@Injectable()
export class AuthService {
  private readonly refreshTtlMs: number;

  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    configService: ConfigService,
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(Session.name)
    private readonly sessionModel: Model<SessionDocument>,
  ) {
    this.refreshTtlMs =
      Number(configService.getOrThrow('REFRESH_TOKEN_TTL_DAYS')) * DAY_MS;
  }

  async register(registerDto: RegisterDto, client: ClientInfo) {
    // Defense in depth: even if RegisterDto changes one day, public sign-up
    // can only ever create a normal user.
    const user = (await this.usersService.create({
      ...registerDto,
      role: Role.User,
    })) as UserDocument;
    return this.startSession(user, client);
  }

  async login(loginDto: LoginDto, client: ClientInfo) {
    const user = await this.usersService.findByEmail(loginDto.email);
    const passwordMatches =
      user?.password != null &&
      (await bcrypt.compare(loginDto.password, user.password));
    if (!user || !passwordMatches) {
      throw new UnauthorizedException('Invalid email or password');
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
      // Atomic "use once": the condition (not revoked, not expired) and the
      // revoke happen in one operation. If 5 requests race with the same
      // token, exactly one matches; the others get null. (Same idea as the
      // inventory $inc fix.)
      const old = await this.sessionModel
        .findOneAndUpdate(
          { tokenHash, revokedAt: null, expiresAt: { $gt: new Date() } },
          { revokedAt: new Date() },
          { session },
        )
        .exec();
      if (!old) {
        // Don't throw here: throwing would abort the transaction, and we
        // decide what to do (reuse detection) outside of it.
        return null;
      }
      const user = await this.usersService.findById(old.user, session);
      if (!user) {
        return null;
      }
      const tokens = await this.createSession(
        user,
        old.familyId,
        client,
        session,
      );
      return tokens;
    });

    if (rotated) {
      return rotated;
    }

    await this.revokeFamilyIfReused(tokenHash);
    throw new UnauthorizedException('Invalid refresh token');
  }

  async logout(sessionId: string, userId: string): Promise<void> {
    await this.sessionModel
      .updateOne(
        { _id: sessionId, user: userId, revokedAt: null },
        { revokedAt: new Date() },
      )
      .exec();
  }

  async logoutAll(userId: string): Promise<void> {
    await this.sessionModel
      .updateMany({ user: userId, revokedAt: null }, { revokedAt: new Date() })
      .exec();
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

  private async startSession(user: UserDocument, client: ClientInfo) {
    const tokens = await this.createSession(user, randomUUID(), client);
    return { ...tokens, user: user.toJSON() };
  }

  private async createSession(
    user: UserDocument,
    familyId: string,
    client: ClientInfo,
    session?: ClientSession,
  ): Promise<TokenPair> {
    const refreshToken = randomBytes(32).toString('base64url');
    const [doc] = await this.sessionModel.create(
      [
        {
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
    });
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
    if (existing) {
      await this.sessionModel
        .updateMany(
          { familyId: existing.familyId, revokedAt: null },
          { revokedAt: new Date() },
        )
        .exec();
    }
  }

  private hash(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }
}
