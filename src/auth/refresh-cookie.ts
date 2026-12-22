import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { CookieOptions, Request, Response } from 'express';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The refresh token of a WEB login, in a cookie:
 * - HttpOnly: page scripts can't read it, so an injected one can't steal it.
 * - SameSite=Strict: not sent with requests that other websites start.
 * - Secure (production): https only. The "__Host-" name makes the browser
 *   refuse the cookie unless it's Secure and belongs to exactly this host, so
 *   another subdomain can't plant its own.
 *
 * Local development is plain http, where some browsers refuse Secure cookies.
 */
@Injectable()
export class RefreshCookie {
  constructor(private readonly config: ConfigService) {}

  set(res: Response, refreshToken: string): void {
    const days = Number(this.config.getOrThrow('REFRESH_TOKEN_TTL_DAYS'));
    res.cookie(this.name, refreshToken, {
      ...this.options,
      maxAge: days * DAY_MS,
    });
  }

  clear(res: Response): void {
    res.clearCookie(this.name, this.options);
  }

  /** The token as sent (base64url, so nothing to decode), or null. */
  read(req: Request): string | null {
    const prefix = `${this.name}=`;
    const pair = (req.headers.cookie ?? '')
      .split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith(prefix));
    return pair?.slice(prefix.length) || null;
  }

  private get secure(): boolean {
    return this.config.get<string>('NODE_ENV') === 'production';
  }

  private get name(): string {
    return this.secure ? '__Host-refresh_token' : 'refresh_token';
  }

  private get options(): CookieOptions {
    return {
      httpOnly: true,
      sameSite: 'strict',
      secure: this.secure,
      path: '/',
    };
  }
}
