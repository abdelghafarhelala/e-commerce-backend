import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { AdminUsersService } from './admin-users.service';
import { AdminUserQueryDto } from './dto/admin-user-query.dto';
import { Role } from './enums/role.enum';

/** For the dashboard's users screen. Changes go to /users/:id. */
@ApiTags('admin users')
@ApiBearerAuth()
@Controller('admin/users')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.Admin)
export class AdminUsersController {
  constructor(private readonly users: AdminUsersService) {}

  @Get()
  @ResponseMessage('users retrieved successfully')
  list(@Query() query: AdminUserQueryDto) {
    return this.users.list(query);
  }

  /** Before ":id", or "totals" would be read as an id. */
  @Get('totals')
  @ResponseMessage('user totals retrieved successfully')
  totals() {
    return this.users.totals();
  }

  /** For the tabs: the list's filters, without the role. */
  @Get('role-counts')
  @ResponseMessage('user counts retrieved successfully')
  roleCounts(@Query() query: AdminUserQueryDto) {
    return this.users.roleCounts(query);
  }

  @Get(':id')
  @ResponseMessage('user retrieved successfully')
  findOne(@Param('id') id: string) {
    return this.users.findOne(id);
  }
}
