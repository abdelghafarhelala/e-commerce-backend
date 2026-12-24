import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { Roles } from '../../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import type { AuthenticatedUser } from '../../auth/strategies/jwt.strategy';
import { ResponseMessage } from '../../common/decorators/response-message.decorator';
import { Role } from '../../users/enums/role.enum';
import { OrdersService } from '../orders.service';
import {
  AskReturnDto,
  ReceiveReturnDto,
  RejectReturnDto,
  ReturnQueryDto,
} from './dto';
import { ReturnsDeskService } from './returns-desk.service';
import { ReturnsService } from './returns.service';

type AuthRequest = Request & { user: AuthenticatedUser };

/** Exchanges and returns of her own orders. */
@ApiTags('returns')
@ApiBearerAuth()
@Controller('orders/:orderNumber/returns')
@UseGuards(JwtAuthGuard)
export class OrderReturnsController {
  constructor(
    private readonly orders: OrdersService,
    private readonly returns: ReturnsService,
  ) {}

  @Get()
  @ResponseMessage('returns retrieved successfully')
  async about(
    @Req() { user }: AuthRequest,
    @Param('orderNumber') orderNumber: string,
  ) {
    return this.returns.about(
      await this.orders.findMine(user.userId, orderNumber),
    );
  }

  @Post()
  @ResponseMessage('request received')
  async ask(
    @Req() { user }: AuthRequest,
    @Param('orderNumber') orderNumber: string,
    @Body() dto: AskReturnDto,
  ) {
    return this.returns.ask(
      await this.orders.findMine(user.userId, orderNumber),
      dto,
    );
  }

  @Post(':returnNumber/cancel')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('request cancelled')
  async cancel(
    @Req() { user }: AuthRequest,
    @Param('orderNumber') orderNumber: string,
    @Param('returnNumber') returnNumber: string,
  ) {
    return this.returns.cancel(
      await this.orders.findMine(user.userId, orderNumber),
      returnNumber,
    );
  }
}

/** The same without an account: the key of her link is the proof. */
@ApiTags('returns')
@ApiHeader({ name: 'X-Order-Token', required: true })
@Controller('guest-orders/current/returns')
export class GuestReturnsController {
  constructor(
    private readonly orders: OrdersService,
    private readonly returns: ReturnsService,
  ) {}

  @Get()
  @ResponseMessage('returns retrieved successfully')
  async about(@Headers('x-order-token') token: string | undefined) {
    return this.returns.about(await this.orders.findByToken(token));
  }

  @Post()
  @ResponseMessage('request received')
  async ask(
    @Headers('x-order-token') token: string | undefined,
    @Body() dto: AskReturnDto,
  ) {
    return this.returns.ask(await this.orders.findByToken(token), dto);
  }

  @Post(':returnNumber/cancel')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('request cancelled')
  async cancel(
    @Headers('x-order-token') token: string | undefined,
    @Param('returnNumber') returnNumber: string,
  ) {
    return this.returns.cancel(
      await this.orders.findByToken(token),
      returnNumber,
    );
  }
}

/** The dashboard. */
@ApiTags('admin returns')
@ApiBearerAuth()
@Controller('admin/returns')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.Admin)
export class AdminReturnsController {
  constructor(private readonly desk: ReturnsDeskService) {}

  @Get()
  @ResponseMessage('returns retrieved successfully')
  list(@Query() query: ReturnQueryDto) {
    return this.desk.list(query);
  }

  /** Before ":returnNumber", or it would be read as a number. */
  @Get('tab-counts')
  @ResponseMessage('return counts retrieved successfully')
  tabCounts(@Query() query: ReturnQueryDto) {
    return this.desk.tabCounts(query);
  }

  @Get(':returnNumber')
  @ResponseMessage('return retrieved successfully')
  findOne(@Param('returnNumber') returnNumber: string) {
    return this.desk.find(returnNumber);
  }

  @Post(':returnNumber/approve')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('request approved')
  approve(
    @Req() { user }: AuthRequest,
    @Param('returnNumber') returnNumber: string,
  ) {
    return this.desk.approve(returnNumber, user);
  }

  @Post(':returnNumber/reject')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('request refused')
  reject(
    @Req() { user }: AuthRequest,
    @Param('returnNumber') returnNumber: string,
    @Body() { answer }: RejectReturnDto,
  ) {
    return this.desk.reject(returnNumber, user, answer);
  }

  @Post(':returnNumber/receive')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('item received')
  receive(
    @Req() { user }: AuthRequest,
    @Param('returnNumber') returnNumber: string,
    @Body() { restock }: ReceiveReturnDto,
  ) {
    return this.desk.receive(returnNumber, user, restock);
  }

  @Post(':returnNumber/refund')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('refund requested')
  refundAgain(@Param('returnNumber') returnNumber: string) {
    return this.desk.refundAgain(returnNumber);
  }

  @Post(':returnNumber/money-given')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('refund recorded')
  moneyGiven(@Param('returnNumber') returnNumber: string) {
    return this.desk.moneyGiven(returnNumber);
  }
}
