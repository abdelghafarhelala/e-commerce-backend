import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

/**
 * The worker process: same code and modules as the API, but no HTTP server.
 * It only runs queue jobs and schedules. Scale it separately from the API
 * (e.g. 4 API servers, 1-2 workers), and deploy it without dropping requests.
 *
 *   npm run start:worker:dev     (APP_ROLE=worker)
 */
async function bootstrap() {
  const app = await NestFactory.createApplicationContext(AppModule);
  const role = app.get(ConfigService).getOrThrow<string>('APP_ROLE');
  if (role === 'api') {
    Logger.error(
      'APP_ROLE=api runs no jobs: start the worker with APP_ROLE=worker',
    );
    await app.close();
    process.exit(1);
  }
  Logger.log(`worker running (APP_ROLE=${role})`, 'Worker');
}
void bootstrap();
