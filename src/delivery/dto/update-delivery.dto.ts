import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { Governorate } from '../../addresses/governorates';

/** 1,000 EGP: more is a slip of the finger. */
const HIGHEST_FEE = 100_000;
const MOST_DAYS = 60;

export class DeliveryPlaceDto {
  @IsEnum(Governorate)
  governorate!: Governorate;

  /** Minor units (piasters). */
  @IsInt()
  @Min(0)
  @Max(HIGHEST_FEE)
  fee!: number;

  /** Both days, or both null. The service checks that they fit together. */
  @ValidateIf((place: DeliveryPlaceDto) => place.minDays !== null)
  @IsInt()
  @Min(0)
  @Max(MOST_DAYS)
  minDays!: number | null;

  @ValidateIf((place: DeliveryPlaceDto) => place.maxDays !== null)
  @IsInt()
  @Min(0)
  @Max(MOST_DAYS)
  maxDays!: number | null;

  /** Not sent: it stays (a dashboard from before doesn't know it). */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MOST_DAYS)
  returnDays?: number | null;

  @IsBoolean()
  isActive!: boolean;
}

/** Only what is sent changes: a place that isn't in the list stays. */
export class UpdateDeliveryDto {
  /** Minor units. null: never free. */
  @IsOptional()
  @IsInt()
  @Min(0)
  freeFrom?: number | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(Object.keys(Governorate).length)
  @ArrayUnique((place: DeliveryPlaceDto) => place?.governorate)
  @ValidateNested({ each: true })
  @Type(() => DeliveryPlaceDto)
  places?: DeliveryPlaceDto[];
}
