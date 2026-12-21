import { Controller, Get, Logger } from '@nestjs/common';
import { OutboxRelayService } from '../src/outbox/outbox-relay.service';
import { LOG_OUTPUT, type LogOutput } from '../src/common/logging/logging';
import { drainQueues } from './utils/jobs';
import { createTestApp, type TestContext } from './utils/test-app';
import { registerShopper } from './utils/users';

/**
 * Phase 11, Step 0: logs a computer can read. The test catches every line
 * the app writes (as Pino would write it to the screen) and checks what a
 * person on call at 3 a.m. needs: one JSON object per line, the request id
 * on every line of a request, and no secrets.
 */
interface Line {
  level: number;
  msg: string;
  requestId?: string;
  jobId?: string;
  job?: string;
  req?: { method: string; url: string };
  res?: { statusCode: number };
  responseTime?: number;
  [key: string]: unknown;
}
const LEVEL = { info: 30, warn: 40, error: 50 };

@Controller('test-logs')
class LogProbeController {
  private readonly logger = new Logger('LogProbe');

  @Get('inside')
  inside() {
    this.logger.log('a line written by a service, inside the request');
    return { ok: true };
  }

  @Get('crash')
  crash() {
    throw new Error('the database said no');
  }
}

describe('Structured logs (e2e)', () => {
  let t: TestContext;
  const raw: string[] = [];
  const output: LogOutput = {
    level: 'info',
    stream: { write: (line: string) => void raw.push(line) },
  };
  const lines = () => raw.map((line) => JSON.parse(line) as Line);
  const ofRequest = (id: string) => lines().filter((l) => l.requestId === id);

  beforeAll(async () => {
    t = await createTestApp({
      controllers: [LogProbeController],
      override: (b) => b.overrideProvider(LOG_OUTPUT).useValue(output),
    });
    await t.resetDb();
  });
  beforeEach(() => {
    raw.length = 0;
  });
  afterAll(() => t.close());

  it('every line is one JSON object', async () => {
    await t.http().get('/store/products').expect(200);
    expect(raw.length).toBeGreaterThan(0);
    for (const line of raw) {
      expect(() => JSON.parse(line)).not.toThrow();
    }
  });

  it('one line per request: method, path, status, time, and the same id as the X-Request-Id header', async () => {
    const res = await t
      .http()
      .get('/store/products?limit=2')
      .set('X-Request-Id', 'support-ticket-42')
      .expect(200);
    expect(res.headers['x-request-id']).toBe('support-ticket-42');

    const [line] = ofRequest('support-ticket-42');
    expect(line).toMatchObject({
      level: LEVEL.info,
      req: { method: 'GET', url: '/v1/store/products?limit=2' },
      res: { statusCode: 200 },
    });
    expect(line.responseTime).toEqual(expect.any(Number));
  });

  it("a service's own line, written during the request, carries the request id too", async () => {
    const res = await t.http().get('/test-logs/inside').expect(200);
    const id = res.headers['x-request-id'];
    const mine = ofRequest(id);
    expect(mine.map((l) => l.msg)).toEqual(
      expect.arrayContaining([
        'a line written by a service, inside the request',
      ]),
    );
    expect(mine).toHaveLength(2); // the service's line + the request line
  });

  it('never writes tokens: Authorization is not logged, secret query values are hidden', async () => {
    await t
      .http()
      .get('/store/products?q=mug&token=reset-secret-123&hmac=abcdef987')
      .set('Authorization', 'Bearer eyJhbGciOi.secret-jwt.sig')
      .set('Cookie', 'session=cookie-secret')
      .expect(200);
    const all = raw.join('\n');
    expect(all).not.toContain('reset-secret-123');
    expect(all).not.toContain('abcdef987');
    expect(all).not.toContain('secret-jwt');
    expect(all).not.toContain('cookie-secret');
    expect(all).toContain('q=mug&token=[Redacted]&hmac=[Redacted]');
  });

  it('a password in a logged object is hidden', () => {
    new Logger('LogProbe').log(
      { user: { email: 'a@b.c', password: 'hunter2' } },
      'object',
    );
    expect(raw.join('\n')).not.toContain('hunter2');
    expect(raw.join('\n')).toContain('[Redacted]');
  });

  it("a client's mistake is a warning, our crash is an error (with the stack, in the log only)", async () => {
    const notFound = await t.http().get('/no-such-page').expect(404);
    expect(ofRequest(notFound.headers['x-request-id'])[0].level).toBe(
      LEVEL.warn,
    );

    const crash = await t.http().get('/test-logs/crash').expect(500);
    expect(JSON.stringify(crash.body)).not.toContain('the database said no');
    const crashLines = ofRequest(crash.headers['x-request-id']);
    expect(crashLines.every((l) => l.level === LEVEL.error)).toBe(true);
    expect(JSON.stringify(crashLines)).toContain('LogProbeController.crash');
  });

  it('health checks are not logged (they come every few seconds)', async () => {
    await t.http().get('/health/live');
    expect(lines().filter((l) => l.req?.url?.startsWith('/health'))).toEqual(
      [],
    );
  });

  it("a queue job's lines carry the job id, and one line says it is done", async () => {
    await registerShopper(t, { verified: false }); // a "verify your email" message
    // What the worker's schedule does every 5 s (schedules are off in tests).
    await t.app.get(OutboxRelayService).relayPending(); // -> event job -> email job
    await drainQueues(t.app);
    const done = lines().filter((l) => l.msg === 'job done');
    expect(done.length).toBeGreaterThan(0);
    for (const line of done) {
      expect(line.jobId).toEqual(expect.any(String));
      expect(line.job).toMatch(/^[a-z-]+\/.+/);
      expect(line.durationMs).toEqual(expect.any(Number));
    }
  });
});
