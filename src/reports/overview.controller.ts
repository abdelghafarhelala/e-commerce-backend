import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { Role } from '../users/enums/role.enum';
import { ChartsQueryDto } from './charts-query.dto';
import { OverviewService } from './overview.service';

@ApiTags('admin overview')
@ApiBearerAuth()
@Controller('admin/overview')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.Admin)
export class OverviewController {
  constructor(private readonly overview: OverviewService) {}

  @Get()
  @ResponseMessage('overview retrieved successfully')
  get() {
    return this.overview.get();
  }

  @Get('charts')
  @ResponseMessage('charts retrieved successfully')
  charts(@Query() { days }: ChartsQueryDto) {
    return this.overview.charts(days ?? 30);
  }
}
