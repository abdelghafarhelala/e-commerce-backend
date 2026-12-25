import { Module, forwardRef } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule, JwtSignOptions } from '@nestjs/jwt';
import { JWT_ALGORITHM, keyId } from './jwt-keys';
import { MongooseModule } from '@nestjs/mongoose';
import { PassportModule } from '@nestjs/passport';
import { durationSeconds } from '../config/env.validation';
import { OutboxModule } from '../outbox/outbox.module';
import { User, UserSchema } from '../users/schemas/user.schema';
import { UsersModule } from '../users/users.module';
import { AccessRevocationService } from './access-revocation.service';
import { AuthController } from './auth.controller';
import { RefreshCookie } from './refresh-cookie';
import { WebAuthController } from './web-auth.controller';
import { AuthService } from './auth.service';
import { GoogleClient } from './google-client';
import { GoogleLoginService } from './google-login.service';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { RolesGuard } from './guards/roles.guard';
import { PasswordResetService } from './password-reset.service';
import { EmailVerificationService } from './email-verification.service';
import { OneTimeTokensService } from './one-time-tokens.service';
import {
  OneTimeToken,
  OneTimeTokenSchema,
} from './schemas/one-time-token.schema';
import { Session, SessionSchema } from './schemas/session.schema';
import { JwtStrategy } from './strategies/jwt.strategy';

@Module({
  imports: [
    forwardRef(() => UsersModule),
    MongooseModule.forFeature([
      { name: Session.name, schema: SessionSchema },
      { name: OneTimeToken.name, schema: OneTimeTokenSchema },
      { name: User.name, schema: UserSchema },
    ]),
    OutboxModule,
    PassportModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        secret: configService.getOrThrow<string>('JWT_ACCESS_SECRET'),
        signOptions: {
          // Phase 8, Step 8: one algorithm, and the name of the key used.
          algorithm: JWT_ALGORITHM,
          keyid: keyId(configService.getOrThrow<string>('JWT_ACCESS_SECRET')),
          // Seconds (the setting is checked: "15m" -> 900, at most 1 hour).
          expiresIn: durationSeconds(
            configService.getOrThrow<string>('JWT_ACCESS_EXPIRES'),
          ) as JwtSignOptions['expiresIn'],
        },
      }),
    }),
  ],
  controllers: [AuthController, WebAuthController],
  providers: [
    AuthService,
    GoogleClient,
    GoogleLoginService,
    AccessRevocationService,
    PasswordResetService,
    OneTimeTokensService,
    EmailVerificationService,
    JwtStrategy,
    JwtAuthGuard,
    RolesGuard,
    RefreshCookie,
  ],
  exports: [
    JwtAuthGuard,
    RolesGuard,
    PasswordResetService,
    EmailVerificationService,
    AccessRevocationService,
  ],
})
export class AuthModule {}
