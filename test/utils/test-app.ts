import { INestApplication, Type } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test, TestingModuleBuilder } from '@nestjs/testing';
import { Connection, Model } from 'mongoose';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../../src/app.module';
import { CacheService } from '../../src/cache/cache.service';
import { configureApp } from '../../src/app.setup';
import { ConfigService } from '@nestjs/config';
import { assertTestBucket } from './storage';
import { API_VERSION, isUnversioned } from '../../src/common/versioning';
import Redis from 'ioredis';
import { APP_ROLE, REDIS_CLIENT, type AppRole } from '../../src/jobs/queues';
import { resetQueues } from './jobs';
import { Gender } from '../../src/users/enums/gender.enum';
import { Role } from '../../src/users/enums/role.enum';

export const ADMIN = { email: 'admin@test.com', password: 'Admin12345' };

export interface TestContext {
  app: INestApplication<App>;
  /** Calls /v1/... (Phase 11), except the addresses that never move. */
  http: () => ReturnType<typeof request>;
  /** Calls the path exactly as written (old addresses, Phase 11 tests). */
  rawHttp: () => ReturnType<typeof request>;
  getModel: <T>(name: string) => Model<T>;
  resetDb: () => Promise<void>;
  loginAsAdmin: () => Promise<string>;
  createCategory: (token: string, name?: string) => Promise<string>;
  close: () => Promise<void>;
}

/**
 * Every test starts with fresh rate limit counters (Phase 8): all tests come
 * from 127.0.0.1, so without this they would use up each other's limits.
 */
async function clearRateLimits(redis: Redis): Promise<void> {
  const keys = await redis.keys(`${process.env.QUEUE_PREFIX}:rate:*`);
  if (keys.length) {
    await redis.del(...keys);
  }
}

/** Builds the real app (same configureApp as main.ts) against this worker's _test database. */
export async function createTestApp(
  options: {
    role?: AppRole;
    /** Runs before init, like main.ts does before listen (e.g. dashboards). */
    beforeInit?: (app: INestApplication<App>) => void;
    /** Replace providers, e.g. a Redis that is down (Phase 6 cache tests). */
    override?: (builder: TestingModuleBuilder) => TestingModuleBuilder;
    /** Test-only routes (e.g. one that crashes on purpose), behind the real global filter. */
    controllers?: Type<unknown>[];
  } = {},
): Promise<TestContext> {
  // Config is read once per test file, so per-app differences are overrides.
  let builder = Test.createTestingModule({
    imports: [AppModule],
    controllers: options.controllers ?? [],
  })
    .overrideProvider(APP_ROLE)
    .useValue(options.role ?? 'all');
  if (options.override) {
    builder = options.override(builder);
  }
  const moduleRef = await builder.compile();

  // Same options as main.ts (rawBody for webhook signatures).
  const app = moduleRef.createNestApplication<INestApplication<App>>({
    rawBody: true,
  });
  configureApp(app);
  options.beforeInit?.(app);
  await app.init();
  // Listen once, on 127.0.0.1 explicitly, for the whole suite.
  // Without this, supertest calls listen(0) for every request: that binds the
  // IPv6 wildcard "::", and macOS may hand it a port another program already
  // holds on 127.0.0.1 (editor language servers, OrbStack, desktop apps). Supertest
  // then sends the request to 127.0.0.1:<port>, the more specific socket wins,
  // and the OTHER program answers: random 404/401/200 or ECONNRESET.
  // Bound to 127.0.0.1 itself, the kernel never gives us a port that is taken
  // there, and supertest reuses this server instead of opening one per request.
  await app.listen(0, '127.0.0.1');

  const connection = app.get<Connection>(getConnectionToken());
  if (!connection.name.endsWith('_test')) {
    // Never let a test wipe a real database.
    throw new Error(`Refusing to run tests against "${connection.name}"`);
  }
  // Same rule for files: never delete files from a real bucket.
  assertTestBucket(app.get(ConfigService).get<string>('STORAGE_BUCKET'));

  const rawHttp = () => request(app.getHttpServer());
  // Phase 11, Step 3: the tests call what the Flutter app will call,
  // /v1/products, written once here instead of in 600 tests.
  const versioned = (path: string) =>
    path.startsWith('/') && !isUnversioned(path.split('?')[0])
      ? `/v${API_VERSION}${path}`
      : path;
  const http = () => {
    const agent = rawHttp();
    return new Proxy(agent, {
      get(target, prop, receiver) {
        const value: unknown = Reflect.get(target, prop, receiver);
        if (
          typeof value === 'function' &&
          ['get', 'post', 'put', 'patch', 'delete'].includes(String(prop))
        ) {
          return (path: string, ...rest: unknown[]) =>
            (value as (...args: unknown[]) => unknown).call(
              target,
              versioned(path),
              ...rest,
            );
        }
        return value;
      },
    });
  };
  const getModel = <T>(name: string) => app.get<Model<T>>(getModelToken(name));

  return {
    app,
    http,
    rawHttp,
    getModel,
    resetDb: async () => {
      await Promise.all([
        ...Object.values(connection.collections).map((c) => c.deleteMany({})),
        resetQueues(app),
        clearRateLimits(app.get<Redis>(REDIS_CLIENT)),
      ]);
      // Cached answers from the previous test would be stale now.
      await app.get(CacheService).invalidatePrefix('');
    },
    loginAsAdmin: async () => {
      const users = getModel<Record<string, unknown>>('User');
      if (!(await users.exists({ email: ADMIN.email }))) {
        // create() (not insertMany) so the password hook hashes it.
        await users.create({
          ...ADMIN,
          name: 'Admin',
          phone: '+201000000000',
          gender: Gender.Male,
          role: Role.Admin,
        });
      }
      const res = await http().post('/auth/login').send(ADMIN).expect(200);
      return res.body.data.accessToken as string;
    },
    createCategory: async (token, name = 'Test Category') => {
      const res = await http()
        .post('/categories')
        .set('Authorization', `Bearer ${token}`)
        .send({ name })
        .expect(201);
      return res.body.data.id as string;
    },
    close: () => app.close(),
  };
}
