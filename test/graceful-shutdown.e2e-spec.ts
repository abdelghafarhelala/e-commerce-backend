import { EmailsService } from '../src/emails/emails.service';
import { EMAILS_QUEUE } from '../src/jobs/queues';
import { fakeEmails, queueOf } from './utils/jobs';
import { createTestApp, type TestContext } from './utils/test-app';

/**
 * Phase 5, Step 10: a deploy stops the process (SIGTERM). The worker stops
 * taking new jobs and FINISHES the ones in progress before exiting.
 */
describe('Graceful shutdown (e2e)', () => {
  let t: TestContext;

  beforeAll(async () => {
    t = await createTestApp();
    await t.resetDb();
  });

  it('a job in progress completes before the app finishes closing', async () => {
    const sender = fakeEmails(t.app);
    sender.reset();
    sender.slowDown(800); // a slow SMTP server
    await t.app.get(EmailsService).enqueue({
      key: 'slow-1',
      to: 'sara@shop.test',
      template: 'order-paid',
      params: { name: 'Sara', orderNumber: 'ORD-1', total: 100 },
    });
    const queue = queueOf(t.app, EMAILS_QUEUE);
    while ((await queue.getActiveCount()) === 0) {
      await new Promise((r) => setTimeout(r, 20));
    }

    const started = Date.now();
    await t.close(); // what SIGTERM triggers (enableShutdownHooks)
    expect(sender.sent).toHaveLength(1); // not lost, not half-done
    expect(Date.now() - started).toBeGreaterThan(300); // close WAITED for it
  });
});
