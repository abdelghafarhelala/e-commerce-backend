import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { Trim } from '../../common/validators/trim';
import { Role } from '../enums/role.enum';
import { PaginationQueryDto } from './pagination-query.dto';

export enum UserSort {
  Newest = 'newest',
  Oldest = 'oldest',
}

export class AdminUserQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Part of a name, an email or a phone' })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ enum: Role })
  @IsOptional()
  @IsEnum(Role)
  role?: Role;

  /** Text, not a boolean: in an address, "false" would become true. */
  @ApiPropertyOptional({ enum: ['true', 'false'] })
  @IsOptional()
  @IsIn(['true', 'false'])
  verified?: 'true' | 'false';

  @ApiPropertyOptional({ enum: ['true', 'false'] })
  @IsOptional()
  @IsIn(['true', 'false'])
  blocked?: 'true' | 'false';

  @ApiPropertyOptional({ enum: UserSort })
  @IsOptional()
  @IsEnum(UserSort)
  sort?: UserSort;
}
