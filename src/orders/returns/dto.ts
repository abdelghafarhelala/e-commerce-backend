import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsMongoId,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { OrderListQueryDto } from '../dto/order-query.dto';
import { ReturnKind, ReturnReason } from './return-state';

const trimmed = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class AskReturnDto {
  /** Which line of the order. */
  @IsMongoId()
  variantId!: string;

  @IsInt()
  @Min(1)
  @Max(1000)
  quantity!: number;

  @IsEnum(ReturnKind)
  kind!: ReturnKind;

  @IsEnum(ReturnReason)
  reason!: ReturnReason;

  /** An exchange: what she wants instead. */
  @IsOptional()
  @IsMongoId()
  wantedVariantId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  @Transform(trimmed)
  note?: string;
}

/** The tabs of the dashboard: what somebody has to do now. */
export enum ReturnTab {
  /** Say yes or no. */
  Asked = 'asked',
  /** Approved: the courier brings it. */
  Coming = 'coming',
  /** It is here, and her money is not back yet. */
  Money = 'money',
  Done = 'done',
  /** Refused by us, or taken back by her. */
  Closed = 'closed',
}

export class ReturnQueryDto extends OrderListQueryDto {
  @IsOptional()
  @IsEnum(ReturnTab)
  tab?: ReturnTab;

  @IsOptional()
  @IsEnum(ReturnKind)
  kind?: ReturnKind;

  /** Exactly this order's. */
  @IsOptional()
  @Matches(/^[\w-]{1,32}$/)
  orderNumber?: string;

  /** Part of a number, a name or a phone. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  @Transform(trimmed)
  search?: string;
}

export class RejectReturnDto {
  /** She reads it: on her order, and in an email. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  @Transform(trimmed)
  answer!: string;
}

export class ReceiveReturnDto {
  /** Can it be sold again? */
  @IsBoolean()
  restock!: boolean;
}
