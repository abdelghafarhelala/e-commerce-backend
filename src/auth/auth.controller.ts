import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { RATE_LIMITS, throttle } from '../common/rate-limit/rate-limits';
import { AuthService } from './auth.service';
import { clientInfo } from './client-info';
import { GoogleLoginDto } from './dto/google-login.dto';
import { LoginDto } from './dto/login.dto';
import {
  ForgotPasswordDto,
  ResetPasswordDto,
  VerifyEmailDto,
} from './dto/password-reset.dto';
import { EmailVerificationService } from './email-verification.service';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { RegisterDto } from './dto/register.dto';
import { GoogleLoginService } from './google-login.service';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { PasswordResetService } from './password-reset.service';
import type { AuthenticatedUser } from './strategies/jwt.strategy';

type AuthRequest = Request & { user: AuthenticatedUser };

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly passwordResets: PasswordResetService,
    private readonly emailVerification: EmailVerificationService,
    private readonly googleLogin: GoogleLoginService,
  ) {}

  /** The link from the "Confirm your email" email. Public: no login needed. */
  @Post('verify-email')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Email verified')
  verifyEmail(@Body() dto: VerifyEmailDto) {
    return this.emailVerification.verify(dto.token);
  }

  /** A new link (the old one stops working). 3 per hour. */
  @Post('verify-email/resend')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ResponseMessage('We sent you a new link')
  async resendVerification(@Req() req: AuthRequest) {
    await this.emailVerification.resend(req.user.userId);
    return null;
  }

  /**
   * Always the same answer, whether the account exists or not: otherwise
   * this endpoint tells attackers which emails have accounts.
   */
  @Post('forgot-password')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('If an account exists for this email, we sent a reset link')
  async forgotPassword(@Body() dto: ForgotPasswordDto, @Req() req: Request) {
    await this.passwordResets.request(dto.email, req.ip ?? 'unknown');
    return null;
  }

  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Password changed. Please log in again on every device')
  async resetPassword(@Body() dto: ResetPasswordDto) {
    await this.passwordResets.reset(dto.token, dto.newPassword);
    return null;
  }

  @Post('register')
  @Throttle(throttle(RATE_LIMITS.register))
  @ResponseMessage('register successfully')
  register(@Body() registerDto: RegisterDto, @Req() req: Request) {
    return this.authService.register(registerDto, clientInfo(req));
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  // Per IP, right or wrong. Wrong passwords have their own limits (AuthService).
  @Throttle(throttle(RATE_LIMITS.login))
  @ResponseMessage('login successfully')
  login(@Body() loginDto: LoginDto, @Req() req: Request) {
    return this.authService.login(loginDto, clientInfo(req));
  }

  /** `clientId: null` = turned off: don't show the button. */
  @Get('google')
  @ResponseMessage('login options retrieved successfully')
  googleOptions() {
    return this.googleLogin.options();
  }

  /**
   * "Continue with Google", for the page Google sent the customer back to.
   * Logs in, or makes the account.
   */
  @Post('google')
  @HttpCode(HttpStatus.OK)
  @Throttle(throttle(RATE_LIMITS.login))
  @ResponseMessage('login successfully')
  google(@Body() dto: GoogleLoginDto, @Req() req: Request) {
    return this.googleLogin.login(dto, clientInfo(req));
  }

  /** Rotates: returns a NEW refresh token; the one sent is now revoked. */
  @Post('refresh')
  @Throttle(throttle(RATE_LIMITS.refresh))
  @ResponseMessage('token refreshed successfully')
  refresh(@Body() refreshTokenDto: RefreshTokenDto, @Req() req: Request) {
    return this.authService.refresh(
      refreshTokenDto.refreshToken,
      clientInfo(req),
    );
  }

  /** Logs out this device only. */
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ResponseMessage('logged out successfully')
  async logout(@Req() req: AuthRequest) {
    await this.authService.logout(req.user.sessionId, req.user.userId);
    return null;
  }

  /** Logs out every device of this user. */
  @Post('logout-all')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ResponseMessage('logged out from all devices')
  async logoutAll(@Req() req: AuthRequest) {
    await this.authService.logoutAll(req.user.userId);
    return null;
  }

  /** Active devices of the current user. */
  @Get('sessions')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  sessions(@Req() req: AuthRequest) {
    return this.authService.listSessions(req.user.userId, req.user.sessionId);
  }
}
