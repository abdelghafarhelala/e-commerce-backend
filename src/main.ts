// First: error reporting starts before the rest of the app loads (Phase 11).
import './instrument';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { migrateOnStart } from './database/migrate-on-start';
import { closeGracefullyOnSignals } from './shutdown';
import { setupQueueDashboard } from './jobs/queue-dashboard';
import { setupSwagger } from './swagger';

async function bootstrap() {
  // rawBody: webhook signatures are checked over the exact bytes received.
  // bufferLogs: lines written while starting wait until Pino is ready.
  const app = await NestFactory.create(AppModule, {
    rawBody: true,
    bufferLogs: true,
  });
  const config = app.get(ConfigService);
  if (config.get('APP_ROLE') === 'worker') {
    // A worker serves no HTTP: it's started with `npm run start:worker`.
    throw new Error('APP_ROLE=worker: start src/worker.ts, not main.ts');
  }

  // Before anything is served or any job runs (off unless MIGRATE_ON_START).
  await migrateOnStart(app);

  configureApp(app);
  // SIGTERM (a deploy, docker stop): not ready, drain, finish what was
  // started, then close (Phase 11, Step 4: src/shutdown.ts).
  closeGracefullyOnSignals(app);
  setupQueueDashboard(app, config.get<string>('QUEUE_DASHBOARD_PASSWORD'));

  // API docs are useful for attackers too: never expose them in production.
  if (config.get<string>('NODE_ENV') !== 'production') {
    setupSwagger(app);
  }

  await app.listen(config.getOrThrow<number>('PORT'));
}
void bootstrap();
