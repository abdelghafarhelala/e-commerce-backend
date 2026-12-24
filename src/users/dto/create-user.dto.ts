import {
  IsEmail,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { Gender } from '../enums/gender.enum';
import { Role } from '../enums/role.enum';

export class CreateUserDto {
  @IsEmail()
  email!: string;

  @IsString()
  @IsNotEmpty()
  phone!: string;

  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsOptional()
  @IsEnum(Role)
  role?: Role;

  /** The website doesn't ask: nothing in the shop needs it. */
  @IsOptional()
  @IsEnum(Gender)
  gender?: Gender;

  /**
   * Length and strength are checked by the password policy (400
   * WEAK_PASSWORD with a reason). The cap here only refuses absurd bodies.
   */
  @IsString()
  @MaxLength(1000)
  password!: string;
}
