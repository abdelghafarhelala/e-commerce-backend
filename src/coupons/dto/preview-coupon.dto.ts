import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';

export class PreviewCouponDto {
  @ApiProperty({ example: 'RAMADAN25' })
  @IsString()
  @Length(1, 40)
  code!: string;
}
