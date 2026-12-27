import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { ChildrenService } from './children.service';
import {
  CreateChildDto,
  FindSizeDto,
  HeightDto,
  UpdateChildDto,
} from './dto/child.dto';

type AuthRequest = Request & { user: AuthenticatedUser };

/** Her own children only. There is no route for the staff, on purpose. */
@ApiTags('children')
@ApiBearerAuth()
@Controller('children')
@UseGuards(JwtAuthGuard)
export class ChildrenController {
  constructor(private readonly children: ChildrenService) {}

  @Get()
  @ResponseMessage('children retrieved successfully')
  findAll(@Req() req: AuthRequest) {
    return this.children.findAll(req.user.userId);
  }

  @Post()
  @ResponseMessage('child created successfully')
  create(@Req() req: AuthRequest, @Body() dto: CreateChildDto) {
    return this.children.create(req.user.userId, dto);
  }

  @Patch(':id')
  @ResponseMessage('child updated successfully')
  update(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Body() dto: UpdateChildDto,
  ) {
    return this.children.update(req.user.userId, id, dto);
  }

  @Delete(':id')
  @ResponseMessage('child deleted successfully')
  remove(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.children.remove(req.user.userId, id);
  }

  @Put(':id/heights/today')
  @ResponseMessage('height saved successfully')
  addHeight(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Body() { cm }: HeightDto,
  ) {
    return this.children.addHeight(req.user.userId, id, cm);
  }

  @Delete(':id/heights/:on')
  @ResponseMessage('height deleted successfully')
  removeHeight(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Param('on') on: string,
  ) {
    return this.children.removeHeight(req.user.userId, id, on);
  }
}

/** Which size? Also without an account. Nothing is saved. */
@ApiTags('storefront')
@Controller('store/sizes')
export class StoreSizesController {
  constructor(private readonly children: ChildrenService) {}

  @Get()
  @ResponseMessage('size chart retrieved successfully')
  chart() {
    return this.children.chart();
  }

  @Get('find')
  @ResponseMessage('size found successfully')
  find(@Query() query: FindSizeDto) {
    return this.children.findSize(query);
  }
}
