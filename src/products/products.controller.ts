import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { Role } from '../users/enums/role.enum';
import { AdjustInventoryDto } from './dto/adjust-inventory.dto';
import { CreateProductDto } from './dto/create-product.dto';
import { CreateVariantDto } from './dto/create-variant.dto';
import { InventoryMovementsQueryDto } from './dto/inventory-movements-query.dto';
import { AdminProductQueryDto } from './dto/admin-product-query.dto';
import { UpdateProductDto } from './dto/update-product.dto';
import { UpdateVariantDto } from './dto/update-variant.dto';
import { ProductsService } from './products.service';

type AuthRequest = {
  user: {
    userId: string;
    email: string;
    role: Role;
  };
};

@ApiTags('products')
@ApiBearerAuth()
@Controller('products')
@UseGuards(JwtAuthGuard, RolesGuard)
// Admins only, reads included (Phase 8, Step 6): shoppers use /store,
// which hides drafts and admin fields.
@Roles(Role.Admin)
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Post()
  @ResponseMessage('product created successfully')
  create(@Body() dto: CreateProductDto, @Req() req: AuthRequest) {
    return this.productsService.create(dto, req.user.userId);
  }

  @Get()
  @ResponseMessage('products retrieved successfully')
  findAll(@Query() query: AdminProductQueryDto) {
    return this.productsService.findAll(query, 'typing');
  }

  // Before ':id', or "totals" would be read as an id.
  @Get('totals')
  @ResponseMessage('product totals retrieved successfully')
  totals() {
    return this.productsService.totals();
  }

  @Post('variants/:variantId/inventory/adjust')
  @ResponseMessage('inventory adjusted successfully')
  adjustInventory(
    @Param('variantId') variantId: string,
    @Body() dto: AdjustInventoryDto,
    @Req() req: AuthRequest,
  ) {
    return this.productsService.adjustInventory(
      variantId,
      dto,
      req.user.userId,
    );
  }

  @Get('variants/:variantId/inventory/movements')
  @ResponseMessage('inventory movements retrieved successfully')
  listMovements(
    @Param('variantId') variantId: string,
    @Query() query: InventoryMovementsQueryDto,
  ) {
    return this.productsService.listMovements(
      variantId,
      query.page,
      query.limit,
    );
  }

  @Get(':id')
  @ResponseMessage('product retrieved successfully')
  findOne(@Param('id') id: string) {
    return this.productsService.findOne(id);
  }

  @Patch(':id')
  @ResponseMessage('product updated successfully')
  update(@Param('id') id: string, @Body() dto: UpdateProductDto) {
    return this.productsService.update(id, dto);
  }

  @Delete(':id')
  @ResponseMessage('product removed successfully')
  remove(@Param('id') id: string) {
    return this.productsService.remove(id);
  }

  @Post(':id/variants')
  @ResponseMessage('variant created successfully')
  addVariant(
    @Param('id') id: string,
    @Body() dto: CreateVariantDto,
    @Req() req: AuthRequest,
  ) {
    return this.productsService.addVariant(id, dto, req.user.userId);
  }

  @Patch(':id/variants/:variantId')
  @ResponseMessage('variant updated successfully')
  updateVariant(
    @Param('id') id: string,
    @Param('variantId') variantId: string,
    @Body() dto: UpdateVariantDto,
  ) {
    return this.productsService.updateVariant(id, variantId, dto);
  }

  @Delete(':id/variants/:variantId')
  @ResponseMessage('variant deleted successfully')
  removeVariant(
    @Param('id') id: string,
    @Param('variantId') variantId: string,
  ) {
    return this.productsService.removeVariant(id, variantId);
  }
}
