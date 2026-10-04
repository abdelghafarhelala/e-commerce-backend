import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  MinLength,
} from 'class-validator';
import { InventoryMovementType } from '../enums/inventory-movement-type.enum';

export class AdjustInventoryDto {
  /** Signed quantity: +10 restock, -2 reduce. */
  @Type(() => Number)
  @IsInt()
  quantity!: number;

  @IsOptional()
  @IsEnum(InventoryMovementType)
  type?: InventoryMovementType;

  @IsOptional()
  @IsString()
  @MinLength(1)
  reason?: string;
}
