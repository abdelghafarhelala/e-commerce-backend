import {
  BadRequestException,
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
import { CheckoutService } from './checkout.service';
import { CheckoutDto } from './dto/checkout.dto';

const IDEMPOTENCY_KEY = /^[\w.:-]{1,128}$/;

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
    if (!idempotencyKey || !IDEMPOTENCY_KEY.test(idempotencyKey)) {
      throw new BadRequestException(
        'Idempotency-Key header is required (letters, digits, - _ . : up to 128)',
      );
    }
    const { order, created } = await this.checkoutService.checkout(
      req.user,
      idempotencyKey,
      dto,
    );
    (res.locals as { statusCode?: number }).statusCode = created
      ? HttpStatus.CREATED
      : HttpStatus.OK;
    return order;
  }
}
