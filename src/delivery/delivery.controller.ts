import { Body, Controller, Get, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { Role } from '../users/enums/role.enum';
import { DeliveryService } from './delivery.service';
import { UpdateDeliveryDto } from './dto/update-delivery.dto';

/** Where we deliver, for how much, and in how many days. */
@ApiTags('storefront')
@Controller('store/delivery')
export class StoreDeliveryController {
  constructor(private readonly delivery: DeliveryService) {}

  @Get()
  @ResponseMessage('delivery prices retrieved successfully')
  read() {
    return this.delivery.forStore();
  }
}

@ApiTags('admin delivery')
@ApiBearerAuth()
@Controller('admin/delivery')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.Admin)
export class AdminDeliveryController {
  constructor(private readonly delivery: DeliveryService) {}

  @Get()
  @ResponseMessage('delivery prices retrieved successfully')
  read() {
    return this.delivery.load();
  }

  /** Only the places in the body change. */
  @Put()
  @ResponseMessage('delivery prices saved')
  update(@Body() dto: UpdateDeliveryDto) {
    return this.delivery.update(dto);
  }
}
