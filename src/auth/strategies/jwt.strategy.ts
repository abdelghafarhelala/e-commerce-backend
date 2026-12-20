import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { Role } from '../../users/enums/role.enum';
import { AccessRevocationService } from '../access-revocation.service';
import { JWT_ALGORITHM, secretForKeyId } from '../jwt-keys';

/** The `kid` in a token's header, read WITHOUT trusting it (just a hint). */
function keyIdOf(rawJwtToken: string): string | undefined {
  try {
    const header = JSON.parse(
      Buffer.from(rawJwtToken.split('.')[0], 'base64url').toString('utf8'),
    ) as { kid?: unknown };
    return typeof header.kid === 'string' ? header.kid : undefined;
  } catch {
    return undefined;
  }
}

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
      // Never what the token's header asks for (Phase 8, Step 8).
      algorithms: [JWT_ALGORITHM],
      // The token's `kid` picks the secret: current, or previous during a
      // key rotation. Anything else: no secret, 401.
      secretOrKeyProvider: (
        _request: unknown,
        rawJwtToken: string,
        done: (error: Error | null, secret?: string) => void,
      ) => {
        const secret = secretForKeyId(
          keyIdOf(rawJwtToken),
          configService.getOrThrow<string>('JWT_ACCESS_SECRET'),
          configService.get<string>('JWT_ACCESS_SECRET_PREVIOUS'),
        );
        if (secret) {
          done(null, secret);
        } else {
          done(new UnauthorizedException('Unknown signing key'));
        }
      },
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
