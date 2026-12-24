import {
  IsNotEmpty,
  IsString,
  IsUrl,
  Length,
  MaxLength,
} from 'class-validator';

export class GoogleLoginDto {
  /** `code` from the address Google sent the customer back to. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  code!: string;

  /** The PKCE verifier whose hash the page sent to Google. */
  @IsString()
  @Length(43, 128)
  codeVerifier!: string;

  /** The same address the page gave to Google. */
  @IsUrl({ require_tld: false, protocols: ['http', 'https'] })
  @MaxLength(500)
  redirectUri!: string;

  /** The random text the page sent to Google for this login. */
  @IsString()
  @Length(20, 128)
  nonce!: string;
}
