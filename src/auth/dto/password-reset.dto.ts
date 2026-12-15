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

  /** 72 bytes is bcrypt's limit: anything longer is silently ignored by it. */
  @IsString()
  @MinLength(8)
  @MaxLength(72)
  newPassword!: string;
}
