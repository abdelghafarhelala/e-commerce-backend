import { IsMongoId, IsString, MaxLength, MinLength } from 'class-validator';

/** "This photo shows the blue one." */
export class ImageColorDto {
  /** One of the product's `imageIds`. */
  @IsMongoId()
  imageId!: string;

  /** The key of a color in the list: "light-blue". */
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  colorKey!: string;
}
