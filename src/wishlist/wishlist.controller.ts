import {
  Controller,
  Delete,
  Get,
  Param,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import type { Request } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { WishlistService } from './wishlist.service';

export class WishlistQueryDto {
  @ApiPropertyOptional({ description: 'nextCursor from the previous page' })
  @IsOptional()
  @IsString()
  after?: string;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}

type AuthRequest = Request & { user: AuthenticatedUser };

@ApiTags('wishlist')
@ApiBearerAuth()
@Controller('users/me/wishlist')
@UseGuards(JwtAuthGuard)
export class WishlistController {
  constructor(private readonly wishlist: WishlistService) {}

  @Get()
  @ResponseMessage('wishlist retrieved successfully')
  list(@Req() req: AuthRequest, @Query() query: WishlistQueryDto) {
    return this.wishlist.list(req.user.userId, query);
  }

  /** For the hearts on a page full of products. At most 200. */
  @Get('ids')
  @ResponseMessage('wishlist ids retrieved successfully')
  ids(@Req() req: AuthRequest) {
    return this.wishlist.ids(req.user.userId);
  }

  /** PUT, not POST: "make sure it's there". Twice = once. */
  @Put(':productId')
  @ResponseMessage('saved to wishlist')
  add(@Req() req: AuthRequest, @Param('productId') productId: string) {
    return this.wishlist.add(req.user.userId, productId);
  }

  @Delete(':productId')
  @ResponseMessage('removed from wishlist')
  remove(@Req() req: AuthRequest, @Param('productId') productId: string) {
    return this.wishlist.remove(req.user.userId, productId);
  }
}
