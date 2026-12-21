import {
  Body,
  Controller,
  Delete,
  Get,
  Patch,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { UpdateMeDto } from './dto/update-me.dto';
import { UsersService } from './users.service';

type AuthRequest = Request & { user: AuthenticatedUser };

export class DeleteMeDto {
  @ApiProperty({ description: 'The current password, typed again' })
  @IsString()
  @Length(1, 72)
  password!: string;
}

/**
 * The logged-in user's own profile, for any role. A separate controller from
 * the admin-only UsersController, and registered BEFORE it in UsersModule:
 * otherwise "GET /users/me" would match "GET /users/:id" (admins only).
 */
@ApiTags('users')
@ApiBearerAuth()
@Controller('users/me')
@UseGuards(JwtAuthGuard)
export class MeController {
  constructor(private readonly usersService: UsersService) {}

  @Get()
  findMe(@Req() req: AuthRequest) {
    return this.usersService.findOne(req.user.userId);
  }

  @Patch()
  @ResponseMessage('profile updated')
  updateMe(@Req() req: AuthRequest, @Body() dto: UpdateMeDto) {
    return this.usersService.updateProfile(req.user.userId, dto);
  }

  /** "Delete my account" (Phase 9). Orders and reviews stay, anonymized. */
  @Delete()
  @ResponseMessage('account deleted')
  deleteMe(@Req() req: AuthRequest, @Body() dto: DeleteMeDto) {
    return this.usersService.removeMe(req.user.userId, dto.password);
  }
}
