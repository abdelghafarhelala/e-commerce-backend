import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { Role } from '../users/enums/role.enum';
import {
  AdminReviewQueryDto,
  CreateReviewDto,
  MyReviewsQueryDto,
  ProductReviewQueryDto,
  UpdateReviewDto,
} from './dto/review.dto';
import { ReviewsService } from './reviews.service';

type AuthRequest = Request & { user: AuthenticatedUser };

/** A logged-in shopper's own reviews. */
@ApiTags('reviews')
@ApiBearerAuth()
@Controller()
@UseGuards(JwtAuthGuard)
export class ReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Post('products/:productId/reviews')
  @ResponseMessage('review created successfully')
  create(
    @Req() req: AuthRequest,
    @Param('productId') productId: string,
    @Body() dto: CreateReviewDto,
  ) {
    return this.reviews.create(req.user.userId, productId, dto);
  }

  @Patch('reviews/:id')
  @ResponseMessage('review updated successfully')
  update(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Body() dto: UpdateReviewDto,
  ) {
    return this.reviews.update(req.user.userId, id, dto);
  }

  @Delete('reviews/:id')
  @ResponseMessage('review deleted successfully')
  remove(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.reviews.remove(req.user.userId, id);
  }

  @Get('users/me/reviews')
  @ResponseMessage('reviews retrieved successfully')
  mine(@Req() req: AuthRequest, @Query() query: MyReviewsQueryDto) {
    return this.reviews.listMine(req.user.userId, query);
  }
}

/** Public: anyone can read a product's visible reviews. */
@ApiTags('storefront')
@Controller('store/products')
export class StoreReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Get(':slug/reviews')
  @ResponseMessage('reviews retrieved successfully')
  list(@Param('slug') slug: string, @Query() query: ProductReviewQueryDto) {
    return this.reviews.listForProduct(slug, query);
  }

  @Get(':slug/reviews/summary')
  @ResponseMessage('review summary retrieved successfully')
  summary(@Param('slug') slug: string) {
    return this.reviews.summaryForProduct(slug);
  }
}

@ApiTags('admin reviews')
@ApiBearerAuth()
@Controller('admin/reviews')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.Admin)
export class AdminReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Get()
  @ResponseMessage('reviews retrieved successfully')
  list(@Query() query: AdminReviewQueryDto) {
    return this.reviews.adminList(query);
  }

  /** Before ":id", or "totals" would be read as an id. */
  @Get('totals')
  @ResponseMessage('review totals retrieved successfully')
  totals() {
    return this.reviews.adminTotals();
  }

  /** For the tabs: the list's filters, without the status. */
  @Get('status-counts')
  @ResponseMessage('review counts retrieved successfully')
  statusCounts(@Query() query: AdminReviewQueryDto) {
    return this.reviews.adminStatusCounts(query);
  }

  @Get(':id')
  @ResponseMessage('review retrieved successfully')
  findOne(@Param('id') id: string) {
    return this.reviews.adminFind(id);
  }

  @Post(':id/hide')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('review hidden')
  hide(@Param('id') id: string) {
    return this.reviews.hide(id);
  }

  @Post(':id/unhide')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('review shown again')
  unhide(@Param('id') id: string) {
    return this.reviews.unhide(id);
  }
}
