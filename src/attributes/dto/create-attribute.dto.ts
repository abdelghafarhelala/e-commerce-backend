import { IsOptional, IsString, MinLength } from 'class-validator';

export class CreateAttributeDto {
  @IsString()
  @MinLength(1)
  name!: string;

  @IsOptional()
  @IsString()
  slug?: string;
}
