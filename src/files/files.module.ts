import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FILE_STORAGE } from './file-storage';
import { S3FileStorage } from './s3-file-storage';

/**
 * File storage (Phase 7). Global, like the queues: uploads, products and
 * the cleanup job all need FILE_STORAGE. Tests can swap it for
 * FakeFileStorage with createTestApp's `override`.
 */
@Global()
@Module({
  providers: [
    {
      provide: FILE_STORAGE,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new S3FileStorage({
          endpoint: config.get<string>('STORAGE_ENDPOINT') ?? '',
          region: config.getOrThrow('STORAGE_REGION'),
          bucket: config.getOrThrow('STORAGE_BUCKET'),
          accessKey: config.getOrThrow('STORAGE_ACCESS_KEY'),
          secretKey: config.getOrThrow('STORAGE_SECRET_KEY'),
        }),
    },
  ],
  exports: [FILE_STORAGE],
})
export class FilesModule {}
