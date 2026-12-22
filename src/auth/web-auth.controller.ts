import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ApiHeader, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { RATE_LIMITS, throttle } from '../common/rate-limit/rate-limits';
import { AuthService } from './auth.service';
import { clientInfo } from './client-info';
import { LoginDto } from './dto/login.dto';
import { WEB_CLIENT_HEADER, WebClientGuard } from './guards/web-client.guard';
import { RefreshCookie } from './refresh-cookie';

/**
 * Login for web pages. Same accounts, sessions and limits as /auth/login, but
 * the refresh token travels in a cookie and is never in the JSON: a browser
 * has no other safe place to keep it. Apps keep using /auth/login.
 */
@ApiTags('auth')
@ApiHeader({ name: WEB_CLIENT_HEADER, required: true, example: '1' })
@Controller('auth/web')
@UseGuards(WebClientGuard)
export class WebAuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly refreshCookie: RefreshCookie,
  ) {}

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @Throttle(throttle(RATE_LIMITS.login))
  @ResponseMessage('login successfully')
  async login(
    @Body() dto: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { accessToken, refreshToken, user } = await this.authService.login(
      dto,
      clientInfo(req),
    );
    this.refreshCookie.set(res, refreshToken);
    return { accessToken, user };
  }

  /** Rotates, like /auth/refresh: each cookie works once. */
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @Throttle(throttle(RATE_LIMITS.refresh))
  @ResponseMessage('token refreshed successfully')
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const token = this.refreshCookie.read(req);
    if (!token) {
      throw new UnauthorizedException('Not logged in');
    }
    try {
      const pair = await this.authService.refresh(token, clientInfo(req));
      this.refreshCookie.set(res, pair.refreshToken);
      return { accessToken: pair.accessToken };
    } catch (error) {
      // Dead for good. Any other error (database down) keeps the cookie.
      if (error instanceof UnauthorizedException) {
        this.refreshCookie.clear(res);
      }
      throw error;
    }
  }

  /**
   * Logs out this browser. The cookie is the proof, so it works even when the
   * access token has expired, and always ends with the cookie removed.
   */
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('logged out successfully')
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const token = this.refreshCookie.read(req);
    if (token) {
      await this.authService.logoutByRefreshToken(token);
    }
    this.refreshCookie.clear(res);
    return null;
  }
}
