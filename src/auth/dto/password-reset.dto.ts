import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';

export class ForgotPasswordDto {
  @IsEmail()
  email!: string;
}

export class ResetPasswordDto {
  @IsString()
  @MinLength(20)
  @MaxLength(100)
  token!: string;

  /** Checked by the password policy (400 WEAK_PASSWORD with a reason). */
  @IsString()
  @MaxLength(1000)
  newPassword!: string;
}

export class VerifyEmailDto {
  @IsString()
  @MinLength(20)
  @MaxLength(100)
  token!: string;
}
