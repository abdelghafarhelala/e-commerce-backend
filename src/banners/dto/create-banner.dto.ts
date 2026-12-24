import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsMongoId,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { Trim } from '../../common/validators/trim';
import { BannerLink, BannerPlace } from '../schemas/banner.schema';

const Title = () =>
  applyDecorators(Trim(), IsString(), MinLength(1), MaxLength(24));

/** An empty field in the form means "nothing": null. */
const Text = (longest: number) =>
  applyDecorators(
    Transform(({ value }: { value: unknown }) =>
      typeof value === 'string' ? value.trim() || null : value,
    ),
    IsOptional(),
    IsString(),
    MaxLength(longest),
  );

export class CreateBannerDto {
  @IsEnum(BannerPlace)
  place!: BannerPlace;

  /** Short: these are very large letters. */
  @Title()
  titleAr!: string;

  @Title()
  titleEn!: string;

  @Text(24)
  secondAr?: string | null;

  @Text(24)
  secondEn?: string | null;

  @Text(60)
  noteAr?: string | null;

  @Text(60)
  noteEn?: string | null;

  @Text(30)
  buttonAr?: string | null;

  @Text(30)
  buttonEn?: string | null;

  @IsEnum(BannerLink)
  linkTo!: BannerLink;

  @IsOptional()
  @IsMongoId()
  linkCategoryId?: string | null;

  @Text(100)
  linkWords?: string | null;

  /** A "ready" banner-image upload. */
  @IsMongoId()
  imageId!: string;

  /** Needed for "top": the picture for computers. */
  @IsOptional()
  @IsMongoId()
  wideImageId?: string | null;

  @IsOptional()
  @IsDateString()
  startsAt?: string | null;

  @IsOptional()
  @IsDateString()
  endsAt?: string | null;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
