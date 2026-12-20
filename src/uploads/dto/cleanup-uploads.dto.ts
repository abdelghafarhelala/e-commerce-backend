import { IsBoolean, IsOptional } from 'class-validator';

export class CleanupUploadsDto {
  /** Default true: only count what would change. */
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
}
