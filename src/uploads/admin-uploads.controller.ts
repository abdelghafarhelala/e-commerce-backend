import { Body, Controller, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { Role } from '../users/enums/role.enum';
import { CreateUploadDto } from './dto/create-upload.dto';
import { UploadsService } from './uploads.service';

type AuthRequest = { user: { userId: string } };

/**
 * Image uploads, admins only (Phase 7). The file itself never comes here:
 * 1. POST /admin/uploads             → a link to PUT the file to the storage
 * 2. PUT  <uploadUrl>                → straight to the storage
 * 3. POST /admin/uploads/:id/complete (Step 3)
 */
@ApiTags('admin uploads')
@ApiBearerAuth()
@Controller('admin/uploads')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.Admin)
export class AdminUploadsController {
  constructor(private readonly uploads: UploadsService) {}

  @Post()
  @ResponseMessage('upload link created')
  create(@Body() dto: CreateUploadDto, @Req() req: AuthRequest) {
    return this.uploads.createUploadLink(dto, req.user.userId);
  }
}
