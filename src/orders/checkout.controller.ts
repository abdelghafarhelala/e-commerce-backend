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
import type { Request, Response } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { requireIdempotencyKey } from '../common/idempotency-key';
import { CheckoutService } from './checkout.service';
import { CheckoutDto } from './dto/checkout.dto';

@ApiTags('checkout')
@ApiBearerAuth()
@Controller('checkout')
@UseGuards(JwtAuthGuard)
export class CheckoutController {
  constructor(private readonly checkoutService: CheckoutService) {}

  /**
   * 201 = order created. 200 = the same Idempotency-Key was sent before:
   * the existing order is returned and nothing is charged or taken again.
   */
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
    const { order, created, payment, notices } =
      await this.checkoutService.checkout(
        req.user,
        requireIdempotencyKey(idempotencyKey),
        dto,
      );
    (res.locals as { statusCode?: number }).statusCode = created
      ? HttpStatus.CREATED
      : HttpStatus.OK;
    // Card: open payment.checkoutUrl. payment null + PAYMENT_NOT_STARTED:
    // offer "Try again" (POST /orders/:orderNumber/pay).
    return { ...order.toJSON(), payment: payment?.toJSON() ?? null, notices };
  }
}
