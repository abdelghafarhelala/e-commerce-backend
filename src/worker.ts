// First: error reporting starts before the rest of the app loads (Phase 11).
import './instrument';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { Logger as PinoLogger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { closeGracefullyOnSignals } from './shutdown';

/**
 * The worker process: same code and modules as the API, but no HTTP server.
 * It only runs queue jobs and schedules. Scale it separately from the API
 * (e.g. 4 API servers, 1-2 workers), and deploy it without dropping requests.
 *
 *   npm run start:worker:dev     (APP_ROLE=worker)
 */
async function bootstrap() {
  const app = await NestFactory.createApplicationContext(AppModule, {
    bufferLogs: true,
  });
  // The same JSON logs as the API (Phase 11), with the job id instead of a
  // request id.
  app.useLogger(app.get(PinoLogger));
  // SIGTERM -> finish the jobs in progress, take no new ones, then exit.
  // The platform must allow time for it (Docker: stop_grace_period,
  // Kubernetes: terminationGracePeriodSeconds). A hard kill (-9) leaves the
  // job "active" until its lock expires; then BullMQ treats it as stalled
  // and another worker runs it again: one more reason jobs are idempotent.
  // Same steps as the API (src/shutdown.ts); a worker has no HTTP to drain.
  closeGracefullyOnSignals(app);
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
