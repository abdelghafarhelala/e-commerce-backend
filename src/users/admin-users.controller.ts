import {
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { AdminUsersService } from './admin-users.service';
import { AdminUserQueryDto } from './dto/admin-user-query.dto';
import { Role } from './enums/role.enum';
import { assertNotYourself } from './own-account';
import { UsersService } from './users.service';

type AuthRequest = Request & { user: AuthenticatedUser };

/** For the dashboard's users screen. A new role and deleting: /users/:id. */
@ApiTags('admin users')
@ApiBearerAuth()
@Controller('admin/users')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.Admin)
export class AdminUsersController {
  constructor(
    private readonly users: AdminUsersService,
    private readonly usersService: UsersService,
  ) {}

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

  /** Logged out everywhere, and no way back in. Nothing is deleted. */
  @Post(':id/block')
  @HttpCode(200)
  @ResponseMessage('user blocked')
  async block(@Req() req: AuthRequest, @Param('id') id: string) {
    assertNotYourself(req.user, id);
    await this.usersService.setBlocked(id, true);
    return this.users.findOne(id);
  }

  @Post(':id/unblock')
  @HttpCode(200)
  @ResponseMessage('user unblocked')
  async unblock(@Param('id') id: string) {
    await this.usersService.setBlocked(id, false);
    return this.users.findOne(id);
  }
}
