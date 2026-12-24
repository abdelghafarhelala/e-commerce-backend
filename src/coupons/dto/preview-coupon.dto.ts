import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';
import { DeliveryPlaceQueryDto } from '../../delivery/dto/delivery-place-query.dto';

export class PreviewCouponDto extends DeliveryPlaceQueryDto {
  @ApiProperty({ example: 'RAMADAN25' })
  @IsString()
  @Length(1, 40)
  code!: string;
}
