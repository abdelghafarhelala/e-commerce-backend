import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { requireIdempotencyKey } from '../common/idempotency-key';
import type { PaymentDocument } from '../payments/schemas/payment.schema';
import { Role } from '../users/enums/role.enum';
import {
  AdminOrderQueryDto,
  CancelOrderDto,
  OrderListQueryDto,
  UpdateOrderStatusDto,
} from './dto/order-query.dto';
import { OrderRefundsService } from './order-refunds.service';
import { OrdersService } from './orders.service';

type AuthRequest = Request & { user: AuthenticatedUser };

/** The customer's own orders. */
@ApiTags('orders')
@ApiBearerAuth()
@Controller('orders')
@UseGuards(JwtAuthGuard)
export class OrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  @Get()
  @ResponseMessage('orders retrieved successfully')
  list(@Req() req: AuthRequest, @Query() query: OrderListQueryDto) {
    return this.ordersService.listMine(req.user.userId, query);
  }

  @Get(':orderNumber')
  @ResponseMessage('order retrieved successfully')
  findOne(@Req() req: AuthRequest, @Param('orderNumber') orderNumber: string) {
    return this.ordersService.findMine(req.user.userId, orderNumber);
  }

  @Post(':orderNumber/cancel')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('order cancelled')
  cancel(
    @Req() req: AuthRequest,
    @Param('orderNumber') orderNumber: string,
    @Body() dto: CancelOrderDto,
  ) {
    // req.user.role is "user" here even for admins acting as customers:
    // the customer route always scopes to the caller's own orders.
    return this.ordersService.cancel(
      orderNumber,
      { ...req.user, role: Role.User },
      dto.reason,
    );
  }

  /** "Try again": a new payment attempt for an unpaid card order. */
  @Post(':orderNumber/pay')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ResponseMessage('payment started')
  async pay(
    @Req() req: AuthRequest,
    @Res({ passthrough: true }) res: Response,
    @Param('orderNumber') orderNumber: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
  ) {
    const key = requireIdempotencyKey(idempotencyKey);
    return paymentAnswer(
      res,
      await this.ordersService.pay(orderNumber, req.user, key),
    );
  }
}

const paymentAnswer = (
  res: Response,
  { payment, created }: { payment: PaymentDocument; created: boolean },
) => {
  (res.locals as { statusCode?: number }).statusCode = created
    ? HttpStatus.CREATED
    : HttpStatus.OK;
  return { orderNumber: payment.orderNumber, payment };
};

/**
 * One order bought without an account. The key from checkout is the proof. It
 * comes in a header: an address is written in logs, a header isn't.
 */
@ApiTags('orders')
@ApiHeader({ name: 'X-Order-Token', required: true })
@Controller('guest-orders/current')
export class GuestOrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  @Get()
  @ResponseMessage('order retrieved successfully')
  findOne(@Headers('x-order-token') token: string | undefined) {
    return this.ordersService.findByToken(token);
  }

  @Post('pay')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ResponseMessage('payment started')
  async pay(
    @Res({ passthrough: true }) res: Response,
    @Headers('x-order-token') token: string | undefined,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
  ) {
    const key = requireIdempotencyKey(idempotencyKey);
    return paymentAnswer(res, await this.ordersService.payByToken(token, key));
  }
}

/** Order management for the admin dashboard. */
@ApiTags('admin orders')
@ApiBearerAuth()
@Controller('admin/orders')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.Admin)
export class AdminOrdersController {
  constructor(
    private readonly ordersService: OrdersService,
    private readonly refunds: OrderRefundsService,
  ) {}

  /** Full refund of a paid card order (cancels it and returns the stock). */
  @Post(':orderNumber/refund')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('refund requested')
  refund(
    @Req() req: AuthRequest,
    @Param('orderNumber') orderNumber: string,
    @Body() dto: CancelOrderDto,
  ) {
    return this.refunds.refund(orderNumber, req.user, dto.reason);
  }

  @Get()
  @ResponseMessage('orders retrieved successfully')
  list(@Query() query: AdminOrderQueryDto) {
    return this.ordersService.adminList(query);
  }

  /** Before ":orderNumber", or "totals" would be read as a number. */
  @Get('totals')
  @ResponseMessage('order totals retrieved successfully')
  totals() {
    return this.ordersService.adminTotals();
  }

  /** For the status tabs: the list's filters, without the status. */
  @Get('status-counts')
  @ResponseMessage('order counts retrieved successfully')
  statusCounts(@Query() query: AdminOrderQueryDto) {
    return this.ordersService.adminStatusCounts(query);
  }

  @Get(':orderNumber')
  @ResponseMessage('order retrieved successfully')
  findOne(@Param('orderNumber') orderNumber: string) {
    return this.ordersService.adminFind(orderNumber);
  }

  @Patch(':orderNumber/status')
  @ResponseMessage('order status updated')
  changeStatus(
    @Req() req: AuthRequest,
    @Param('orderNumber') orderNumber: string,
    @Body() dto: UpdateOrderStatusDto,
  ) {
    return this.ordersService.changeStatus(
      orderNumber,
      dto.status,
      req.user,
      dto.reason,
    );
  }
}
