import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { AddressesService } from './addresses.service';
import { CreateAddressDto, UpdateAddressDto } from './dto/address.dto';

type AuthRequest = Request & { user: AuthenticatedUser };

@ApiTags('addresses')
@ApiBearerAuth()
@Controller('addresses')
@UseGuards(JwtAuthGuard)
export class AddressesController {
  constructor(private readonly addressesService: AddressesService) {}

  @Get()
  @ResponseMessage('addresses retrieved successfully')
  findAll(@Req() req: AuthRequest) {
    return this.addressesService.findAll(req.user.userId);
  }

  @Post()
  @ResponseMessage('address created successfully')
  create(@Req() req: AuthRequest, @Body() dto: CreateAddressDto) {
    return this.addressesService.create(req.user.userId, dto);
  }

  @Patch(':id')
  @ResponseMessage('address updated successfully')
  update(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Body() dto: UpdateAddressDto,
  ) {
    return this.addressesService.update(req.user.userId, id, dto);
  }

  @Delete(':id')
  @ResponseMessage('address deleted successfully')
  remove(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.addressesService.remove(req.user.userId, id);
  }

  @Post(':id/default')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('default address updated')
  setDefault(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.addressesService.setDefault(req.user.userId, id);
  }
}
