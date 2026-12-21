import './utils/short-drain';
import { Controller, Get } from '@nestjs/common';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { EmailProcessor } from '../src/emails/email.processor';
import { gracefulShutdown } from '../src/shutdown';
import { queueOf } from './utils/jobs';
import { createTestApp, type TestContext } from './utils/test-app';

/**
 * Phase 11, Step 4: what happens during a deploy. The platform sends
 * SIGTERM while shoppers are mid-request and a job is mid-way. Nothing
 * that was started may be cut in half.
 *
 * "Gates" (Phase 10, Step 3): promises the test opens itself, so the
 * request and the job stay in progress exactly as long as the test wants,
 * with no guessed timings.
 */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}
const requestArrived = gate();
const requestMayFinish = gate();

@Controller('test-shutdown')
class SlowController {
  @Get('slow')
  async slow() {
    requestArrived.open();
    await requestMayFinish.opened;
    return { finished: true };
  }
}

const until = async (condition: () => boolean) => {
  while (!condition()) {
    await new Promise((resolve) => setImmediate(resolve));
  }
};

describe('Graceful shutdown (e2e)', () => {
  let t: TestContext;

  beforeAll(async () => {
    t = await createTestApp({ controllers: [SlowController] });
    await t.resetDb();
  });

  it('not ready at once, then the request and the job in progress both finish, then it closes', async () => {
    const events: string[] = [];
    const server = t.app.getHttpServer() as Server;
    const { port } = server.address() as AddressInfo;

    // A job in progress: it waits on a gate, then uses the database.
    const jobStarted = gate();
    const jobMayFinish = gate();
    const handle = jest
      .spyOn(t.app.get(EmailProcessor), 'handle')
      .mockImplementation(async () => {
        jobStarted.open();
        await jobMayFinish.opened;
        await t.getModel('User').countDocuments(); // the database is still open
        events.push('job finished');
      });
    await queueOf(t.app, 'emails').add('send', {});
    await jobStarted.opened;

    // A request in progress.
    const slow = t
      .http()
      .get('/test-shutdown/slow')
      .then((res) => {
        events.push('request answered');
        return res;
      });
    await requestArrived.opened;

    // SIGTERM arrives (main.ts calls exactly this).
    const exit = jest.fn();
    const closed = gracefulShutdown(t.app, { signal: 'SIGTERM', exit }).then(
      () => events.push('closed'),
    );

    // 1. At once: not ready, so the load balancer stops sending shoppers.
    //    (During the drain delay the server still answers.)
    const ready = await t.http().get('/health/ready');
    expect(ready.status).toBe(503);
    expect(ready.body.data.app).toEqual({
      status: 'down',
      message: 'shutting down',
    });

    // 2. After the drain delay, Nest closes in order. First the queue
    //    workers: they wait for the job in progress (the database is
    //    still open)...
    jobMayFinish.open();
    // 3. ...then the HTTP server: no new connections, but the request in
    //    progress still gets its answer.
    await until(() => !server.listening);
    expect(events).toEqual(['job finished']);
    requestMayFinish.open();

    const res = await slow;
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ finished: true });

    await closed;
    expect(events).toEqual(['job finished', 'request answered', 'closed']);
    expect(exit).not.toHaveBeenCalled(); // well before the deadline
    expect(handle).toHaveBeenCalledTimes(1); // finished once, not cut and run again

    // 4. Closed: a new connection is refused.
    await expect(
      fetch(`http://127.0.0.1:${port}/health/live`),
    ).rejects.toThrow();
  });
});
