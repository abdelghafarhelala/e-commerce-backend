import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Transform } from 'class-transformer';
import { IsEmail, IsMongoId, MaxLength } from 'class-validator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { RATE_LIMITS, throttle } from '../common/rate-limit/rate-limits';
import { Role } from '../users/enums/role.enum';
import { StockAlertsService } from './stock-alerts.service';

export class AddStockAlertDto {
  @IsMongoId()
  variantId!: string;

  @IsEmail()
  @MaxLength(254)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  email!: string;
}

export class WaitingQueryDto {
  @IsMongoId()
  product!: string;
}

/** "Tell me when it's back". Without an account too. */
@ApiTags('storefront')
@Controller('store/stock-alerts')
export class StoreStockAlertsController {
  constructor(private readonly alerts: StockAlertsService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @Throttle(throttle(RATE_LIMITS.stockAlerts))
  @ResponseMessage('we will write when it is back')
  add(@Body() { variantId, email }: AddStockAlertDto) {
    return this.alerts.add(variantId, email);
  }
}

@ApiTags('admin products')
@ApiBearerAuth()
@Controller('admin/stock-alerts')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.Admin)
export class AdminStockAlertsController {
  constructor(private readonly alerts: StockAlertsService) {}

  /** Only numbers: whose addresses they are is not needed to restock. */
  @Get()
  @ResponseMessage('waiting customers retrieved successfully')
  waiting(@Query() { product }: WaitingQueryDto) {
    return this.alerts.waitingFor(product);
  }
}
