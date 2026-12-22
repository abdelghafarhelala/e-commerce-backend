import {
  Body,
  Controller,
  Delete,
  Get,
  HttpStatus,
  Param,
  Patch,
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
import { ApiException } from '../common/errors/api-exception';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { CreateUserDto } from './dto/create-user.dto';
import { PaginationQueryDto } from './dto/pagination-query.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { Role } from './enums/role.enum';
import { UsersService } from './users.service';

type AuthRequest = Request & { user: AuthenticatedUser };

@ApiTags('users')
@ApiBearerAuth()
@Controller('users')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.Admin)
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Post()
  @ResponseMessage('user created successfully')
  create(@Body() createUserDto: CreateUserDto) {
    return this.usersService.createByAdmin(createUserDto);
  }

  @Get()
  @ResponseMessage('users retrieved successfully')
  findAll(@Query() query: PaginationQueryDto) {
    return this.usersService.findAll(query.page, query.limit);
  }

  @Get(':id')
  @ResponseMessage('user retrieved successfully')
  findOne(@Param('id') id: string) {
    return this.usersService.findOne(id);
  }

  @Patch(':id')
  @ResponseMessage('user updated successfully')
  update(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Body() updateUserDto: UpdateUserDto,
  ) {
    if (updateUserDto.role && updateUserDto.role !== Role.Admin) {
      this.notYourself(req, id);
    }
    return this.usersService.update(id, updateUserDto);
  }

  @Delete(':id')
  @ResponseMessage('user deleted successfully')
  remove(@Req() req: AuthRequest, @Param('id') id: string) {
    this.notYourself(req, id);
    return this.usersService.remove(id);
  }

  /**
   * An admin can't lock themselves out with one wrong click, so a shop never
   * ends up without an admin. Another admin can do it for them. (Deleting
   * your own account is DELETE /users/me: it asks for the password.)
   */
  private notYourself(req: AuthRequest, id: string): void {
    if (req.user.userId !== id.toLowerCase()) return;
    throw new ApiException(
      HttpStatus.CONFLICT,
      'OWN_ACCOUNT',
      'You can’t delete your own account or take away your own admin role here',
    );
  }
}
