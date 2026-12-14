import { PartialType } from '@nestjs/swagger';
import {
  IsBoolean,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { EGYPT_MOBILE, Governorate } from '../governorates';

export class CreateAddressDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  fullName!: string;

  @Matches(EGYPT_MOBILE, {
    message: 'phone must be an Egyptian mobile number (01xxxxxxxxx)',
  })
  phone!: string;

  @IsEnum(Governorate)
  governorate!: Governorate;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  city!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  street!: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  building?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  floor?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  apartment?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  landmark?: string;

  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;
}

/** isDefault is changed only through POST /addresses/:id/default. */
export class UpdateAddressDto extends PartialType(CreateAddressDto) {}
