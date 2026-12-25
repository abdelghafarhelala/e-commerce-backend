import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiException } from '../common/errors/api-exception';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];

/** What a page got back from Google, and what it had sent there. */
export interface GoogleCode {
  /** Works once, for a few minutes, and only with our secret. */
  code: string;
  /** PKCE: proves that whoever brings the code also started the login. */
  codeVerifier: string;
  /** Exactly the page Google sent the customer back to. */
  redirectUri: string;
  /** A random text of this one login. Google puts it into its answer. */
  nonce: string;
}

export interface GoogleAccount {
  /** Google's own id of this person. Never changes; an email can. */
  id: string;
  email: string;
  name: string;
  /**
   * The mailbox itself is Google's (gmail.com, or a company on Google). For
   * any other address, Google only checked it once, maybe years ago.
   */
  ownsMailbox: boolean;
}

interface Claims {
  iss?: string;
  aud?: string;
  exp?: number;
  nonce?: string;
  sub?: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  hd?: string;
}

/** The only place that talks to Google. */
@Injectable()
export class GoogleClient {
  private readonly logger = new Logger(GoogleClient.name);
  /** Not a secret: it's in the address of Google's page. null: turned off. */
  readonly clientId: string | null;
  private readonly secret: string | null;

  constructor(config: ConfigService) {
    this.clientId = config.get<string>('GOOGLE_CLIENT_ID') || null;
    this.secret = config.get<string>('GOOGLE_CLIENT_SECRET') || null;
  }

  async accountOf(input: GoogleCode): Promise<GoogleAccount> {
    if (!this.clientId || !this.secret) {
      throw new ApiException(
        HttpStatus.NOT_FOUND,
        'GOOGLE_OFF',
        'Login with Google is turned off',
      );
    }
    const claims = claimsOf(await this.swap(input));
    // It came from Google itself, over https, so nobody else wrote it (OpenID
    // Connect 3.1.3.7 lets us skip the signature then). But is it for us, for
    // this login, and for now?
    if (
      !claims?.sub ||
      !claims.email ||
      !ISSUERS.includes(claims.iss ?? '') ||
      claims.aud !== this.clientId ||
      claims.nonce !== input.nonce ||
      !((claims.exp ?? 0) * 1000 > Date.now())
    ) {
      throw failed();
    }
    if (claims.email_verified !== true) {
      throw new ApiException(
        HttpStatus.FORBIDDEN,
        'GOOGLE_EMAIL_NOT_VERIFIED',
        'Google has not verified this email',
      );
    }
    const email = claims.email.trim().toLowerCase();
    return {
      id: claims.sub,
      email,
      name: claims.name?.trim().slice(0, 100) || email.split('@')[0],
      ownsMailbox: email.endsWith('@gmail.com') || Boolean(claims.hd),
    };
  }

  /** The code for an "ID token": who this is, in Google's words. */
  private async swap(input: GoogleCode): Promise<string> {
    let response: Response;
    try {
      response = await fetch(TOKEN_URL, {
        method: 'POST',
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: input.code,
          code_verifier: input.codeVerifier,
          redirect_uri: input.redirectUri,
          client_id: this.clientId!,
          client_secret: this.secret!,
        }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      this.logger.warn(`google unreachable: ${String(error)}`);
      throw unreachable();
    }
    if (response.status >= 500) {
      this.logger.warn(`google answered ${response.status}`);
      throw unreachable();
    }
    const body = (await response.json().catch(() => ({}))) as {
      id_token?: string;
      error?: string;
    };
    if (!response.ok || !body.id_token) {
      // Only Google's word for it: "invalid_client" means OUR setup is wrong.
      this.logger.warn(`google refused the code: ${body.error ?? 'no token'}`);
      throw failed();
    }
    return body.id_token;
  }
}

/** The middle part of "header.claims.signature". */
function claimsOf(token: string): Claims | null {
  try {
    return JSON.parse(
      Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'),
    ) as Claims;
  } catch {
    return null;
  }
}

const failed = () =>
  new ApiException(
    HttpStatus.BAD_REQUEST,
    'GOOGLE_FAILED',
    'The login with Google did not work. Start again.',
  );
const unreachable = () =>
  new ApiException(
    HttpStatus.BAD_GATEWAY,
    'GOOGLE_UNREACHABLE',
    'Google does not answer. Try again.',
  );
