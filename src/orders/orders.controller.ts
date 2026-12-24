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
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { requireIdempotencyKey } from '../common/idempotency-key';
import type { PaymentDocument } from '../payments/schemas/payment.schema';
import { RATE_LIMITS, throttle } from '../common/rate-limit/rate-limits';
import { Role } from '../users/enums/role.enum';
import { customerView } from './customer-view';
import {
  AdminOrderQueryDto,
  CancelOrderDto,
  FindGuestOrderDto,
  MyOrdersQueryDto,
  UpdateOrderStatusDto,
} from './dto/order-query.dto';
import { GuestOrderFinderService } from './guest-order-finder.service';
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
  async list(@Req() req: AuthRequest, @Query() query: MyOrdersQueryDto) {
    const { data, ...page } = await this.ordersService.listMine(
      req.user.userId,
      query,
    );
    return { data: data.map(customerView), ...page };
  }

  @Get(':orderNumber')
  @ResponseMessage('order retrieved successfully')
  async findOne(
    @Req() req: AuthRequest,
    @Param('orderNumber') orderNumber: string,
  ) {
    return customerView(
      await this.ordersService.findMine(req.user.userId, orderNumber),
    );
  }

  @Post(':orderNumber/cancel')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('order cancelled')
  async cancel(
    @Req() req: AuthRequest,
    @Param('orderNumber') orderNumber: string,
    @Body() dto: CancelOrderDto,
  ) {
    // req.user.role is "user" here even for admins acting as customers:
    // the customer route always scopes to the caller's own orders.
    return customerView(
      await this.ordersService.cancel(
        orderNumber,
        { ...req.user, role: Role.User },
        dto.reason,
      ),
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

/** Orders bought without an account. */
@ApiTags('orders')
@Controller('guest-orders')
export class GuestOrdersController {
  constructor(
    private readonly ordersService: OrdersService,
    private readonly finder: GuestOrderFinderService,
  ) {}

  /** Without the link: shows less. A POST, so no mobile number in a log. */
  @Post('find')
  @HttpCode(HttpStatus.OK)
  @Throttle(throttle(RATE_LIMITS.findOrder))
  @ResponseMessage('order retrieved successfully')
  find(@Body() dto: FindGuestOrderDto) {
    return this.finder.find(dto);
  }

  // "current": the one of this key. The key from checkout is the proof. It
  // comes in a header: an address is written in logs, a header isn't.
  @Get('current')
  @ApiHeader({ name: 'X-Order-Token', required: true })
  @ResponseMessage('order retrieved successfully')
  async findOne(@Headers('x-order-token') token: string | undefined) {
    return customerView(await this.ordersService.findByToken(token));
  }

  @Post('current/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiHeader({ name: 'X-Order-Token', required: true })
  @ResponseMessage('order cancelled')
  async cancel(
    @Headers('x-order-token') token: string | undefined,
    @Body() dto: CancelOrderDto,
  ) {
    return customerView(
      await this.ordersService.cancelByToken(token, dto.reason),
    );
  }

  @Post('current/pay')
  @ApiHeader({ name: 'X-Order-Token', required: true })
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
