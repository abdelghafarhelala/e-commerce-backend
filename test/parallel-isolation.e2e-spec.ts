import { getConnectionToken } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import { ConfigService } from '@nestjs/config';
import { createTestApp, type TestContext } from './utils/test-app';
import { testWorld } from './utils/test-world';

/**
 * Phase 10, Step 4: test files run in parallel, on several Jest "workers".
 * Each worker gets its OWN database and Redis prefix, so one worker's
 * resetDb() never empties another worker's data.
 */
describe('Each test worker has its own world (e2e)', () => {
  let t: TestContext;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());

  it('different workers get different databases and Redis prefixes', () => {
    const worlds = [1, 2, 3, 4].map((id) => testWorld(String(id)));
    expect(new Set(worlds.map((w) => w.database)).size).toBe(4);
    expect(new Set(worlds.map((w) => w.redisPrefix)).size).toBe(4);
    // The safety rule still holds: only databases ending in _test.
    for (const w of worlds) expect(w.database.endsWith('_test')).toBe(true);
  });

  it('this app uses the world of the worker it runs on', () => {
    const mine = testWorld(process.env.JEST_WORKER_ID);
    expect(t.app.get<Connection>(getConnectionToken()).name).toBe(
      mine.database,
    );
    expect(t.app.get(ConfigService).get('QUEUE_PREFIX')).toBe(mine.redisPrefix);
  });
});
