import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { Role } from '../users/enums/role.enum';
import { CleanupUploadsDto } from './dto/cleanup-uploads.dto';
import { CreateUploadDto } from './dto/create-upload.dto';
import { UploadCleanupService } from './upload-cleanup.service';
import { UploadsService } from './uploads.service';

type AuthRequest = { user: { userId: string } };

/**
 * Image uploads, admins only (Phase 7). The file itself never comes here:
 * 1. POST /admin/uploads             → a link to PUT the file to the storage
 * 2. PUT  <uploadUrl>                → straight to the storage
 * 3. POST /admin/uploads/:id/complete → 202, the image job starts
 * 4. GET  /admin/uploads/:id          → poll until ready or rejected
 */
@ApiTags('admin uploads')
@ApiBearerAuth()
@Controller('admin/uploads')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.Admin)
export class AdminUploadsController {
  constructor(
    private readonly uploads: UploadsService,
    private readonly cleanup: UploadCleanupService,
  ) {}

  @Post()
  @ResponseMessage('upload link created')
  create(@Body() dto: CreateUploadDto, @Req() req: AuthRequest) {
    return this.uploads.createUploadLink(dto, req.user.userId);
  }

  /**
   * The nightly cleanup, now. A DRY RUN unless `dryRun: false` is sent:
   * look at what it would delete before trusting it.
   */
  @Post('cleanup')
  @HttpCode(HttpStatus.OK)
  runCleanup(@Body() dto: CleanupUploadsDto) {
    return this.cleanup.run({ dryRun: dto.dryRun ?? true });
  }

  /** 202 Accepted: "received, still working on it" (the job runs next). */
  @Post(':id/complete')
  @HttpCode(HttpStatus.ACCEPTED)
  @ResponseMessage('upload received, processing')
  complete(@Param('id') id: string, @Req() req: AuthRequest) {
    return this.uploads.complete(id, req.user.userId);
  }

  @Get(':id')
  view(@Param('id') id: string, @Req() req: AuthRequest) {
    return this.uploads.view(id, req.user.userId);
  }
}
