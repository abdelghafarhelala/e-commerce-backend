import {
  BadRequestException,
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
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../auth/guards/optional-jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { DeliveryPlaceQueryDto } from '../delivery/dto/delivery-place-query.dto';
import { CART_TOKEN_HEADER } from './cart.constants';
import { CartService, type CartOwner } from './cart.service';
import { AddCartItemDto, UpdateCartItemDto } from './dto/cart-item.dto';

type CartRequest = Request & { user?: AuthenticatedUser };

/**
 * Works for guests (X-Cart-Token header) and logged-in users (JWT).
 * A logged-in user always gets their own cart; X-Cart-Token is then only
 * used by POST /cart/merge.
 */
@ApiTags('cart')
@ApiBearerAuth()
@ApiHeader({
  name: 'X-Cart-Token',
  required: false,
  description: 'Guest cart token (returned once as cartToken by the first add)',
})
@Controller('cart')
@UseGuards(OptionalJwtAuthGuard)
export class CartController {
  constructor(private readonly cartService: CartService) {}

  @Get()
  @ResponseMessage('cart retrieved successfully')
  get(
    @Req() req: CartRequest,
    @Query() { governorate }: DeliveryPlaceQueryDto,
  ) {
    return this.cartService.getCart(this.owner(req), governorate);
  }

  @Post('items')
  @ResponseMessage('item added to cart')
  add(
    @Req() req: CartRequest,
    @Body() dto: AddCartItemDto,
    @Query() { governorate }: DeliveryPlaceQueryDto,
  ) {
    return this.cartService.addItem(this.owner(req), dto, governorate);
  }

  @Patch('items/:variantId')
  @ResponseMessage('cart item updated')
  update(
    @Req() req: CartRequest,
    @Param('variantId') variantId: string,
    @Body() dto: UpdateCartItemDto,
    @Query() { governorate }: DeliveryPlaceQueryDto,
  ) {
    return this.cartService.updateItem(
      this.owner(req),
      variantId,
      dto.quantity,
      governorate,
    );
  }

  @Delete('items/:variantId')
  @ResponseMessage('cart item removed')
  remove(@Req() req: CartRequest, @Param('variantId') variantId: string) {
    return this.cartService.removeItem(this.owner(req), variantId);
  }

  @Delete()
  @ResponseMessage('cart emptied')
  clear(@Req() req: CartRequest) {
    return this.cartService.clear(this.owner(req));
  }

  /** Call right after login/register with the JWT AND the guest cart token. */
  @Post('merge')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  @ResponseMessage('guest cart merged')
  merge(@Req() req: CartRequest) {
    const guestToken = this.guestToken(req);
    if (!guestToken) {
      throw new BadRequestException('X-Cart-Token header is required');
    }
    return this.cartService.merge(req.user!.userId, guestToken);
  }

  private owner(req: CartRequest): CartOwner {
    return req.user
      ? { userId: req.user.userId }
      : { guestToken: this.guestToken(req) };
  }

  private guestToken(req: CartRequest): string | undefined {
    const value = req.headers[CART_TOKEN_HEADER];
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  }
}
