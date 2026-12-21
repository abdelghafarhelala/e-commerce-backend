/**
 * Phase 9, Step 0: run the database migrations.
 *
 *   npm run migrate                 # every pending migration, in order
 *   npm run migrate:status          # what ran, what's pending (changes nothing)
 *   npm run migrate:<name>          # one migration by hand (e.g. migrate:product-summary)
 *
 * Reads MONGO_URI from .env; to target another database, prefix the command
 * with MONGO_URI=mongodb://... It boots the Nest app WITHOUT an HTTP server
 * and without workers or schedules (APP_ROLE=api, JOBS_ENABLED=false, set
 * by the npm scripts): some migrations reuse app services.
 */
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getConnectionToken } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import { AppModule } from '../app.module';
import { MigrationRunner } from './migration-runner';
import { MIGRATIONS } from './migrations';

async function main() {
  const [command = 'up', only] = process.argv.slice(2);
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });
  try {
    const db = app.get<Connection>(getConnectionToken()).db!;
    console.log(`Database: ${db.databaseName}`);

    if (command === 'status') {
      const status = await new MigrationRunner(db, MIGRATIONS).status();
      for (const d of status.done) {
        console.log(
          `  done     ${d._id}  (${d.ranAt.toISOString()}, ${d.ms} ms)`,
        );
      }
      for (const id of status.pending) {
        console.log(`  PENDING  ${id}`);
      }
      if (status.lock) {
        console.log(
          `  lock held by ${status.lock.owner} until ${status.lock.expiresAt.toISOString()}`,
        );
      }
      console.log(
        `${status.done.length} done, ${status.pending.length} pending`,
      );
      return;
    }

    if (command === 'only') {
      // One migration by hand: it is recorded as done too, so `migrate`
      // won't run it again.
      const migration = MIGRATIONS.find((m) => m.id.endsWith(only ?? '-none-'));
      if (!migration) {
        throw new Error(`No migration ending with "${only}"`);
      }
      await new MigrationRunner(db, [migration], { app }).run();
      return;
    }

    const ran = await new MigrationRunner(db, MIGRATIONS, { app }).run();
    console.log(`${ran.length} migration(s) ran`);
  } finally {
    await app.close();
  }
}

main().catch((error) => {
  new Logger('Migrate').error(error instanceof Error ? error.message : error);
  process.exit(1);
});
