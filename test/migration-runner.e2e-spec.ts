import { getConnectionToken } from '@nestjs/mongoose';
import type { Db } from 'mongodb';
import { Connection } from 'mongoose';
import {
  Migration,
  MigrationLockedError,
  MigrationRunner,
  MIGRATIONS_COLLECTION,
} from '../src/database/migration-runner';
import { MIGRATIONS } from '../src/database/migrations';
import { createTestApp, TestContext } from './utils/test-app';

/** Phase 9, Step 0: the database remembers which migrations ran. */
describe('Migration runner (e2e)', () => {
  let ctx: TestContext;
  let db: Db;
  const quiet = { log: () => undefined };

  beforeAll(async () => {
    ctx = await createTestApp();
    db = ctx.app.get<Connection>(getConnectionToken()).db!;
  });
  beforeEach(async () => {
    await db.collection(MIGRATIONS_COLLECTION).deleteMany({});
  });
  afterAll(async () => {
    await db.collection(MIGRATIONS_COLLECTION).deleteMany({});
    await ctx.close();
  });

  /** A fake migration that remembers how often it ran. */
  function fake(id: string, body?: () => void | Promise<void>) {
    const m = {
      id,
      description: `fake ${id}`,
      runs: 0,
      up: async () => {
        m.runs++;
        await body?.();
      },
    };
    return m;
  }

  it('runs the pending migrations in id order, records them, and runs nothing the second time', async () => {
    const order: string[] = [];
    const b = fake('2026-02-01-b', () => {
      order.push('b');
    });
    const a = fake('2026-01-01-a', () => {
      order.push('a');
    });
    const runner = new MigrationRunner(db, [b, a], quiet);

    expect(await runner.run()).toEqual(['2026-01-01-a', '2026-02-01-b']);
    expect(order).toEqual(['a', 'b']);
    const records = await db
      .collection(MIGRATIONS_COLLECTION)
      .find({})
      .toArray();
    expect(records.map((r) => r._id).sort()).toEqual([
      '2026-01-01-a',
      '2026-02-01-b',
    ]);
    expect(records[0].ranAt).toBeInstanceOf(Date);

    expect(await runner.run()).toEqual([]);
    expect(a.runs).toBe(1);
    expect(b.runs).toBe(1);
  });

  it('does not record a migration that throws, and does not start the next one', async () => {
    const broken = fake('2026-01-01-broken', () =>
      Promise.reject(new Error('boom')),
    );
    const next = fake('2026-02-01-next');
    const runner = new MigrationRunner(db, [broken, next], quiet);

    await expect(runner.run()).rejects.toThrow('boom');
    expect(next.runs).toBe(0);
    expect((await runner.status()).pending).toEqual([
      '2026-01-01-broken',
      '2026-02-01-next',
    ]);
    // The lock was released: a fixed migration can run right away.
    expect((await runner.status()).lock).toBeNull();
  });

  it('status lists done and pending, and writes nothing', async () => {
    const runner = new MigrationRunner(db, [fake('2026-01-01-a')], quiet);
    await runner.run();
    const later = new MigrationRunner(
      db,
      [fake('2026-01-01-a'), fake('2026-03-01-c')],
      quiet,
    );

    const before = await db.collection(MIGRATIONS_COLLECTION).countDocuments();
    const status = await later.status();
    expect(status.done.map((d) => d._id)).toEqual(['2026-01-01-a']);
    expect(status.pending).toEqual(['2026-03-01-c']);
    expect(await db.collection(MIGRATIONS_COLLECTION).countDocuments()).toBe(
      before,
    );
  });

  it('two runs at the same time: each migration runs once, the other run stops with a clear message', async () => {
    // A gate instead of a timer (Phase 10, Step 3): the slow migration
    // stays "running" until the test opens the gate, so the second run
    // surely starts while the first holds the lock. No guessing a delay.
    let started!: () => void;
    const isRunning = new Promise<void>((r) => (started = r));
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const slow = fake('2026-01-01-slow', () => {
      started();
      return gate;
    });
    const other = fake('2026-02-01-other');
    const list: Migration[] = [slow, other];

    const first = new MigrationRunner(db, list, quiet).run();
    await isRunning;
    const second = new MigrationRunner(db, list, quiet).run();
    await second.catch(() => undefined); // refused at once: the lock is taken
    open();
    const results = await Promise.allSettled([first, second]);

    expect(slow.runs).toBe(1);
    expect(other.runs).toBe(1);
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(MigrationLockedError);
  });

  it('takes over a lock that expired (a run that crashed)', async () => {
    await db.collection(MIGRATIONS_COLLECTION).insertOne({
      _id: 'lock' as never,
      owner: 'crashed run',
      takenAt: new Date(Date.now() - 60 * 60_000),
      expiresAt: new Date(Date.now() - 30 * 60_000),
    });
    const m = fake('2026-01-01-a');
    await new MigrationRunner(db, [m], quiet).run();
    expect(m.runs).toBe(1);
  });

  it('after the seed marks everything as run, nothing is pending', async () => {
    const runner = new MigrationRunner(db, MIGRATIONS, quiet);
    expect((await runner.status()).pending.length).toBe(MIGRATIONS.length);

    await runner.markAllAsRun();

    expect((await runner.status()).pending).toEqual([]);
  });

  it('registers the existing migrations, in file order, with unique ids', () => {
    const ids = MIGRATIONS.map((m) => m.id);
    expect(ids).toEqual([...ids].sort());
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain('2026-11-29-string-refs-to-objectid');
    expect(ids).toContain('2026-12-20-mark-users-verified');
  });
});
