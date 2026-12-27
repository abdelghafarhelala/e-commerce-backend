import { Body, Controller, Get, Put, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { Role } from '../users/enums/role.enum';
import { UpdateShopSettingsDto } from './dto/update-shop-settings.dto';
import { ShopSettingsService } from './shop-settings.service';

/** How to reach the shop, and what it says on every page. */
@ApiTags('storefront')
@Controller('store/settings')
export class StoreSettingsController {
  constructor(
    private readonly settings: ShopSettingsService,
    private readonly config: ConfigService,
  ) {}

  @Get()
  @ResponseMessage('shop settings retrieved successfully')
  async read() {
    return {
      ...(await this.settings.current()),
      // A setting of the server, not of the dashboard.
      cardPayments: this.config.getOrThrow<boolean>('CARD_PAYMENTS'),
    };
  }
}

@ApiTags('admin settings')
@ApiBearerAuth()
@Controller('admin/settings')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.Admin)
export class AdminSettingsController {
  constructor(private readonly settings: ShopSettingsService) {}

  @Get()
  @ResponseMessage('shop settings retrieved successfully')
  read() {
    return this.settings.load();
  }

  /** Only the fields in the body change. */
  @Put()
  @ResponseMessage('shop settings saved')
  update(@Body() dto: UpdateShopSettingsDto) {
    return this.settings.update(dto);
  }
}
