import {
  Body,
  Controller,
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
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../auth/guards/optional-jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { CART_TOKEN_HEADER } from '../cart/cart.constants';
import { CartService } from '../cart/cart.service';
import { ApiException } from '../common/errors/api-exception';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { RATE_LIMITS, throttle } from '../common/rate-limit/rate-limits';
import { Role } from '../users/enums/role.enum';
import { CouponsService } from './coupons.service';
import { CouponQueryDto } from './dto/coupon-query.dto';
import { CreateCouponDto } from './dto/create-coupon.dto';
import { PreviewCouponDto } from './dto/preview-coupon.dto';
import { UpdateCouponDto } from './dto/update-coupon.dto';

/**
 * Admins manage coupons. There is NO public "list coupons": a code is a
 * secret to share, not a catalog.
 */
@ApiTags('admin coupons')
@ApiBearerAuth()
@Controller('admin/coupons')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.Admin)
export class AdminCouponsController {
  constructor(private readonly coupons: CouponsService) {}

  @Post()
  @ResponseMessage('coupon created successfully')
  create(@Body() dto: CreateCouponDto) {
    return this.coupons.create(dto);
  }

  @Get()
  @ResponseMessage('coupons retrieved successfully')
  list(@Query() query: CouponQueryDto) {
    return this.coupons.list(query);
  }

  /** Before ":id", or "totals" would be read as an id. */
  @Get('totals')
  @ResponseMessage('coupon totals retrieved successfully')
  totals() {
    return this.coupons.totals();
  }

  /** For the tabs: the list's filters, without the state. */
  @Get('state-counts')
  @ResponseMessage('coupon counts retrieved successfully')
  stateCounts(@Query() query: CouponQueryDto) {
    return this.coupons.stateCounts(query);
  }

  @Get(':id')
  @ResponseMessage('coupon retrieved successfully')
  findOne(@Param('id') id: string) {
    return this.coupons.findOne(id);
  }

  @Patch(':id')
  @ResponseMessage('coupon updated successfully')
  update(@Param('id') id: string, @Body() dto: UpdateCouponDto) {
    return this.coupons.update(id, dto);
  }

  @Post(':id/deactivate')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('coupon deactivated')
  deactivate(@Param('id') id: string) {
    return this.coupons.deactivate(id);
  }
}

type CartRequest = Request & { user?: AuthenticatedUser };

/** "What would this code take off my cart?" Guests and users, like the cart. */
@ApiTags('cart')
@ApiBearerAuth()
@Controller('cart/coupon')
@UseGuards(OptionalJwtAuthGuard)
export class CouponPreviewController {
  constructor(
    private readonly coupons: CouponsService,
    private readonly cart: CartService,
  ) {}

  @Post('preview')
  @HttpCode(HttpStatus.OK)
  @Throttle(throttle(RATE_LIMITS.couponPreview))
  @ResponseMessage('coupon checked')
  async preview(@Req() req: CartRequest, @Body() dto: PreviewCouponDto) {
    const header = req.headers[CART_TOKEN_HEADER];
    const owner = req.user
      ? { userId: req.user.userId }
      : { guestToken: typeof header === 'string' ? header.trim() : undefined };
    const view = await this.cart.getCart(owner);
    if (!view.items.length) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        'CART_EMPTY',
        'Your cart is empty',
      );
    }
    return this.coupons.preview(
      dto.code,
      view.subtotal,
      req.user?.userId,
      dto.governorate,
    );
  }
}
