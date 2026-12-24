import {
  Body,
  Controller,
  Headers,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { requireIdempotencyKey } from '../common/idempotency-key';
import { CART_TOKEN_HEADER } from '../cart/cart.constants';
import { RATE_LIMITS, throttle } from '../common/rate-limit/rate-limits';
import { type CheckoutResult, CheckoutService } from './checkout.service';
import { CheckoutDto, GuestCheckoutDto } from './dto/checkout.dto';

/**
 * 201 = order created. 200 = the same Idempotency-Key was sent before: the
 * existing order is returned and nothing is charged or taken again.
 * Card: open payment.checkoutUrl. payment null + PAYMENT_NOT_STARTED: offer
 * "Try again" (.../pay).
 */
function answer(
  res: Response,
  { order, created, payment, notices }: CheckoutResult,
) {
  (res.locals as { statusCode?: number }).statusCode = created
    ? HttpStatus.CREATED
    : HttpStatus.OK;
  return { ...order.toJSON(), payment: payment?.toJSON() ?? null, notices };
}

@ApiTags('checkout')
@ApiBearerAuth()
@Controller('checkout')
@UseGuards(JwtAuthGuard)
export class CheckoutController {
  constructor(private readonly checkoutService: CheckoutService) {}

  @Post()
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description:
      'One UUID per checkout attempt. Reuse it on every retry of that attempt.',
  })
  @ResponseMessage('order placed successfully')
  async checkout(
    @Req() req: Request & { user: AuthenticatedUser },
    @Res({ passthrough: true }) res: Response,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() dto: CheckoutDto,
  ) {
    return answer(
      res,
      await this.checkoutService.checkout(
        req.user,
        requireIdempotencyKey(idempotencyKey),
        dto,
      ),
    );
  }
}

/**
 * Buying without an account. The proof of the cart is its token, the proof of
 * the order is the `accessToken` in the answer: only here, and only once more
 * when the same request is repeated.
 */
@ApiTags('checkout')
@Controller('checkout/guest')
export class GuestCheckoutController {
  constructor(private readonly checkoutService: CheckoutService) {}

  @Post()
  @Throttle(throttle(RATE_LIMITS.checkoutGuestTries))
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiHeader({ name: 'X-Cart-Token', required: true })
  @ResponseMessage('order placed successfully')
  async checkout(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Headers(CART_TOKEN_HEADER) cartToken: string | undefined,
    @Body() dto: GuestCheckoutDto,
  ) {
    const result = await this.checkoutService.guestCheckout(
      { cartToken: cartToken?.trim() || undefined, ip: req.ip ?? '' },
      requireIdempotencyKey(idempotencyKey),
      dto,
    );
    return {
      ...answer(res, result),
      accessToken: result.order.accessToken,
    };
  }
}
