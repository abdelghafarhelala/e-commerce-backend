import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { Role } from '../../users/enums/role.enum';
import { AccessRevocationService } from '../access-revocation.service';

export interface AccessTokenPayload {
  sub: string;
  email: string;
  role: Role;
  /** Session (device) id, used by logout. */
  sid: string;
  /** Issued at, in seconds (set by the JWT library). */
  iat?: number;
  /**
   * Issued at, in MILLISECONDS (ours). `iat` is whole seconds: a login in the
   * same second as "log out everywhere" would look older than it is.
   */
  iatMs?: number;
}

export interface AuthenticatedUser {
  userId: string;
  email: string;
  role: Role;
  sessionId: string;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    configService: ConfigService,
    private readonly revocations: AccessRevocationService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: configService.getOrThrow<string>('JWT_ACCESS_SECRET'),
    });
  }

  /** The signature and expiry are already checked; then: taken back? */
  async validate(payload: AccessTokenPayload): Promise<AuthenticatedUser> {
    const issuedAtMs = payload.iatMs ?? (payload.iat ?? 0) * 1000;
    if (!(await this.revocations.isStillValid(payload.sub, issuedAtMs))) {
      throw new UnauthorizedException('This session has ended, log in again');
    }
    return {
      userId: payload.sub,
      email: payload.email,
      role: payload.role,
      sessionId: payload.sid,
    };
  }
}
