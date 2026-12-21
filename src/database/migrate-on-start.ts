import { INestApplicationContext, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { getConnectionToken } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import { MigrationRunner } from './migration-runner';
import { MIGRATIONS } from './migrations';

/**
 * MIGRATE_ON_START=true: run the pending migrations as the app starts
 * (staging on a free plan, which has no separate "before deploy" step).
 *
 * Called by main.ts right after the app is created: MongoDB is connected,
 * but the HTTP server and the queue workers have not started yet, so no
 * request or job ever sees the old data shape. Loading the app's code once
 * instead of twice (a separate `migrate` process) halves the start on a
 * 0.1 CPU machine. Safe on every start: done migrations are skipped, and a
 * lock stops two copies from running them at once (Phase 9).
 */
export async function migrateOnStart(
  app: INestApplicationContext,
): Promise<void> {
  if (!app.get(ConfigService).get<boolean>('MIGRATE_ON_START')) return;
  const logger = new Logger('Migrations');
  const db = app.get<Connection>(getConnectionToken()).db!;
  const ran = await new MigrationRunner(db, MIGRATIONS, {
    app,
    log: (line) => logger.log(line.trim()),
  }).run();
  logger.log(`${ran.length} migration(s) ran on start`);
}
