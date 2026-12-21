import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { Trim } from '../../common/validators/trim';

export class CreateAttributeDto {
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  name!: string;

  /** Cleaned like a name (slugify): "Big Size!" -> "big-size". */
  @IsOptional()
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  slug?: string;
}
