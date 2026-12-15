import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

/** GET /store/products/suggest?q=blue mu (search as you type). */
export class SuggestQueryDto {
  @ApiProperty({ description: 'What the shopper typed so far.' })
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  q!: string;
}
