import { ApiProperty } from '@nestjs/swagger';
import { IsEnum, IsInt, IsString, MaxLength, Min } from 'class-validator';
import { UploadPurpose } from '../upload-state';

/**
 * "I want to upload this file." The app says what it is and how big;
 * the server chooses the file's name. The type is checked in the service,
 * so it can answer with a clear code (UPLOAD_TYPE_NOT_ALLOWED).
 */
export class CreateUploadDto {
  @IsEnum(UploadPurpose)
  purpose!: UploadPurpose;

  @ApiProperty({ example: 'image/jpeg' })
  @IsString()
  @MaxLength(100)
  contentType!: string;

  /** Exact size in bytes: the upload link only accepts this size. */
  @ApiProperty({ example: 2345678 })
  @IsInt()
  @Min(1)
  size!: number;
}
