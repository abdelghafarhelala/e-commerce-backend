import { ConfigService } from '@nestjs/config';
import { getConnectionToken } from '@nestjs/mongoose';
import type { Db } from 'mongodb';
import { Connection } from 'mongoose';
import { migrateOnStart } from '../src/database/migrate-on-start';
import { MIGRATIONS_COLLECTION } from '../src/database/migration-runner';
import { MIGRATIONS } from '../src/database/migrations';
import { createTestApp, TestContext } from './utils/test-app';

/**
 * Staging on a free plan (no separate "before deploy" step): the app can run
 * the pending migrations itself as it starts, before it serves requests or
 * runs jobs, instead of loading all its code twice (two processes).
 */
describe('Migrations on start (e2e)', () => {
  let t: TestContext;
  let db: Db;
  const done = async () =>
    (await db.collection(MIGRATIONS_COLLECTION).find().toArray())
      .map((d) => d._id as unknown as string)
      .filter((id) => !id.startsWith('lock'))
      .sort();

  /** MIGRATE_ON_START as the server's settings would give it. */
  const withSetting = (value: boolean) => {
    const config = t.app.get(ConfigService);
    const real = config.get.bind(config);
    jest
      .spyOn(config, 'get')
      .mockImplementation((key: string) =>
        key === 'MIGRATE_ON_START' ? value : real(key),
      );
  };

  beforeAll(async () => {
    t = await createTestApp();
    db = t.app.get<Connection>(getConnectionToken()).db!;
  });
  beforeEach(async () => {
    jest.restoreAllMocks();
    await t.resetDb();
    await db.collection(MIGRATIONS_COLLECTION).deleteMany({});
  });
  afterAll(async () => {
    await db.collection(MIGRATIONS_COLLECTION).deleteMany({});
    await t.close();
  });

  it('off by default: changes nothing', async () => {
    expect(t.app.get(ConfigService).get('MIGRATE_ON_START')).toBe(false);
    await migrateOnStart(t.app);
    expect(await done()).toEqual([]);
  });

  it('on: runs every pending migration, once', async () => {
    withSetting(true);
    await migrateOnStart(t.app);
    const all = MIGRATIONS.map((m) => m.id).sort();
    expect(await done()).toEqual(all);

    // The next start (a restart, a wake-up) has nothing left to run.
    await migrateOnStart(t.app);
    expect(await done()).toEqual(all);
  });
});
