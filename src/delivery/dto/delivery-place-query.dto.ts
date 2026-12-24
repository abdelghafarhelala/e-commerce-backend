import { IsEnum, IsOptional } from 'class-validator';
import { Governorate } from '../../addresses/governorates';

/** Where to? Without it, a delivery price is "from". */
export class DeliveryPlaceQueryDto {
  @IsOptional()
  @IsEnum(Governorate)
  governorate?: Governorate;
}
