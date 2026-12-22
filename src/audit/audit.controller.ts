import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { Role } from '../users/enums/role.enum';
import { AuditListService } from './audit-list.service';
import { AuditQueryDto } from './dto/audit-query.dto';

/** Read-only on purpose: there is no route to change or delete a line. */
@ApiTags('admin audit')
@ApiBearerAuth()
@Controller('admin/audit')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.Admin)
export class AuditController {
  constructor(private readonly audit: AuditListService) {}

  @Get()
  @ResponseMessage('audit log retrieved successfully')
  list(@Query() query: AuditQueryDto) {
    return this.audit.list(query);
  }

  /** Before ":id", or "totals" would be read as an id. */
  @Get('totals')
  @ResponseMessage('audit totals retrieved successfully')
  totals() {
    return this.audit.totals();
  }

  /** For the tabs: the list's filters, without the group. */
  @Get('group-counts')
  @ResponseMessage('audit counts retrieved successfully')
  groupCounts(@Query() query: AuditQueryDto) {
    return this.audit.groupCounts(query);
  }

  @Get(':id')
  @ResponseMessage('audit line retrieved successfully')
  findOne(@Param('id') id: string) {
    return this.audit.findOne(id);
  }
}
