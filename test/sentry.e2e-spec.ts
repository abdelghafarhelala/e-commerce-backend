import { Controller, Get } from '@nestjs/common';
import * as Sentry from '@sentry/nestjs';
import type { Job } from 'bullmq';
import { initSentry } from '../src/common/errors/sentry';
import { EmailProcessor } from '../src/emails/email.processor';
import { createTestApp, type TestContext } from './utils/test-app';

/**
 * Phase 11, Step 2: crashes go to Sentry, and nothing else does. Sentry is
 * started with a fake "transport" (the part that sends over the network),
 * so the events stay here, in memory, where the test can read them.
 */
interface SentryEvent {
  tags?: Record<string, string>;
  user?: Record<string, unknown>;
  request?: Record<string, unknown>;
  exception?: { values?: { value?: string }[] };
}

@Controller('test-sentry')
class SentryProbeController {
  @Get('crash')
  crash() {
    throw new Error('sentry probe: the database said no');
  }
}

describe('Crash reports (e2e)', () => {
  let t: TestContext;
  const sent: SentryEvent[] = [];

  /** Every item of type "event" in the envelopes Sentry tried to send. */
  const collect = (body: string | Uint8Array) => {
    const text =
      typeof body === 'string' ? body : new TextDecoder().decode(body);
    const lines = text.split('\n').filter(Boolean);
    for (let i = 1; i < lines.length - 1; i++) {
      const header = JSON.parse(lines[i]) as { type?: string };
      if (header.type === 'event') {
        sent.push(JSON.parse(lines[i + 1]) as SentryEvent);
      }
    }
  };
  const events = async () => {
    await Sentry.flush(2000);
    return sent;
  };

  beforeAll(async () => {
    const on = initSentry(
      {
        SENTRY_DSN: 'https://public@sentry.example.invalid/1',
        NODE_ENV: 'test',
      },
      (options) =>
        Sentry.createTransport(options, (request) => {
          collect(request.body);
          return Promise.resolve({ statusCode: 200 });
        }),
    );
    expect(on).toBe(true);
    t = await createTestApp({ controllers: [SentryProbeController] });
  });
  beforeEach(async () => {
    await Sentry.flush(2000);
    sent.length = 0;
  });
  afterAll(async () => {
    await t.close();
    await Sentry.close(2000);
  });

  it('a crash is reported once, with the request id and the route, and no secrets', async () => {
    const res = await t
      .http()
      .get('/test-sentry/crash?q=mug&token=tok-zzz-secret')
      .set('X-Request-Id', 'sentry-req-1')
      .set('Authorization', 'Bearer header.jwt-secret-part.sig')
      .set('Cookie', 'session=cookie-secret')
      .expect(500);
    // The client still gets the short answer.
    expect(res.body).toEqual({
      statusCode: 500,
      message: 'Internal server error',
      data: null,
    });

    const [event, ...more] = await events();
    expect(more).toHaveLength(0);
    expect(event.tags).toMatchObject({
      requestId: 'sentry-req-1',
      route: 'GET /v1/test-sentry/crash',
    });
    expect(event.exception?.values?.[0]?.value).toBe(
      'sentry probe: the database said no',
    );
    const all = JSON.stringify(event);
    expect(all).not.toContain('tok-zzz-secret');
    expect(all).not.toContain('jwt-secret-part');
    expect(all).not.toContain('cookie-secret');
  });

  it("a client's mistake is not a crash: 404 and 400 send nothing", async () => {
    await t.http().get('/no-such-page').expect(404);
    await t.http().post('/auth/login').send({}).expect(400);
    expect(await events()).toHaveLength(0);
  });

  it('a job that failed for good (dead letter) is reported, with the job; a retry is not', async () => {
    const processor = t.app.get(EmailProcessor);
    const job = (finishedOn?: number) =>
      ({
        id: '77',
        queueName: 'emails',
        name: 'send',
        attemptsMade: 5,
        finishedOn,
      }) as Job;

    processor.onFailed(job(undefined), new Error('smtp is down')); // will retry
    expect(await events()).toHaveLength(0);

    processor.onFailed(job(Date.now()), new Error('smtp is down'));
    const [event] = await events();
    expect(event.tags).toMatchObject({ jobId: '77', job: 'emails/send' });
  });
});
