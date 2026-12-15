import {
  BadRequestException,
  Controller,
  Get,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Role } from '../users/enums/role.enum';
import { ReportsService } from './reports.service';
import { zonedDayRange } from './time-zone';

@ApiTags('admin reports')
@ApiBearerAuth()
@Controller('admin/reports')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.Admin)
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  /** A stored daily report (YYYY-MM-DD, business time zone). */
  @Get('daily/:date')
  find(@Param('date') date: string) {
    return this.reports.find(validDay(date));
  }

  /** Builds (or rebuilds) a day now, e.g. after fixing data. */
  @Post('daily/:date')
  build(@Param('date') date: string) {
    return this.reports.buildDaily(validDay(date));
  }
}

function validDay(date: string): string {
  try {
    zonedDayRange(date, 'UTC');
    return date;
  } catch {
    throw new BadRequestException('date must be a valid YYYY-MM-DD');
  }
}
