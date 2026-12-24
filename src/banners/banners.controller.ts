import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { Role } from '../users/enums/role.enum';
import { BannersService } from './banners.service';
import { CreateBannerDto } from './dto/create-banner.dto';
import { UpdateBannerDto } from './dto/update-banner.dto';

/** What the home page shows now. */
@ApiTags('storefront')
@Controller('store/banners')
export class StoreBannersController {
  constructor(private readonly banners: BannersService) {}

  @Get()
  @ResponseMessage('banners retrieved successfully')
  read() {
    return this.banners.forStore();
  }
}

@ApiTags('admin banners')
@ApiBearerAuth()
@Controller('admin/banners')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.Admin)
export class AdminBannersController {
  constructor(private readonly banners: BannersService) {}

  /** All of them, no pages: a shop has a few. */
  @Get()
  @ResponseMessage('banners retrieved successfully')
  list() {
    return this.banners.list();
  }

  @Post()
  @ResponseMessage('banner created successfully')
  create(@Body() dto: CreateBannerDto) {
    return this.banners.create(dto);
  }

  @Patch(':id')
  @ResponseMessage('banner updated successfully')
  update(@Param('id') id: string, @Body() dto: UpdateBannerDto) {
    return this.banners.update(id, dto);
  }

  @Delete(':id')
  @ResponseMessage('banner deleted successfully')
  remove(@Param('id') id: string) {
    return this.banners.remove(id);
  }
}
