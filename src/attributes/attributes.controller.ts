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
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { Role } from '../users/enums/role.enum';
import { AttributesService } from './attributes.service';
import {
  CreateAttributeValueDto,
  SizeChartDto,
  UpdateAttributeValueDto,
} from './dto/attribute-value.dto';
import { AttributeQueryDto } from './dto/attribute-query.dto';
import { CreateAttributeDto } from './dto/create-attribute.dto';
import { UpdateAttributeDto } from './dto/update-attribute.dto';

@ApiTags('attributes')
@ApiBearerAuth()
@Controller('attributes')
@UseGuards(JwtAuthGuard, RolesGuard)
// Admins only, reads included (Phase 8, Step 6): shoppers use /store,
// which hides drafts and admin fields.
@Roles(Role.Admin)
export class AttributesController {
  constructor(private readonly attributesService: AttributesService) {}

  @Post()
  @ResponseMessage('attribute created successfully')
  create(@Body() dto: CreateAttributeDto) {
    return this.attributesService.create(dto);
  }

  @Get()
  @ResponseMessage('attributes retrieved successfully')
  findAll(@Query() query: AttributeQueryDto) {
    return this.attributesService.findAll(
      query.page,
      query.limit,
      query.search,
    );
  }

  /** Before ":id", or "usage" would be read as an id. */
  @Get('usage')
  @ResponseMessage('attribute usage retrieved successfully')
  usage() {
    return this.attributesService.usage();
  }

  @Get(':id')
  @ResponseMessage('attribute retrieved successfully')
  findOne(@Param('id') id: string) {
    return this.attributesService.findOne(id);
  }

  @Patch(':id')
  @ResponseMessage('attribute updated successfully')
  update(@Param('id') id: string, @Body() dto: UpdateAttributeDto) {
    return this.attributesService.update(id, dto);
  }

  @Delete(':id')
  @ResponseMessage('attribute deleted successfully')
  remove(@Param('id') id: string) {
    return this.attributesService.remove(id);
  }

  // The values of "Size" and "Color". Each answers the whole attribute.

  @Post(':id/values')
  @ResponseMessage('attribute value created successfully')
  addValue(@Param('id') id: string, @Body() dto: CreateAttributeValueDto) {
    return this.attributesService.addValue(id, dto);
  }

  @Patch(':id/values/:key')
  @ResponseMessage('attribute value updated successfully')
  updateValue(
    @Param('id') id: string,
    @Param('key') key: string,
    @Body() dto: UpdateAttributeValueDto,
  ) {
    return this.attributesService.updateValue(id, key, dto);
  }

  /** All heights of the sizes at once: every line is saved, or none. */
  @Put(':id/size-chart')
  @ResponseMessage('size chart updated successfully')
  updateSizeChart(@Param('id') id: string, @Body() dto: SizeChartDto) {
    return this.attributesService.updateSizeChart(id, dto);
  }

  @Delete(':id/values/:key')
  @ResponseMessage('attribute value deleted successfully')
  removeValue(@Param('id') id: string, @Param('key') key: string) {
    return this.attributesService.removeValue(id, key);
  }
}
