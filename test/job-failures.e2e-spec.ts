import { PermanentEmailError } from '../src/emails/email-sender';
import { EmailsService } from '../src/emails/emails.service';
import { EMAILS_QUEUE } from '../src/jobs/queues';
import { drainQueues, fakeEmails, queueOf } from './utils/jobs';
import { createTestApp, type TestContext } from './utils/test-app';
import { bearer, registerShopper } from './utils/users';

/**
 * Phase 5, Steps 4-5: jobs fail. Retry what can succeed later, stop at once
 * for what never will, keep the rest for a human, and never send twice.
 */
describe('Job failures, dead letters and idempotent consumers (e2e)', () => {
  let t: TestContext;
  let admin: { Authorization: string };

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await t.resetDb();
    await t.getModel('EmailLog').syncIndexes();
    admin = bearer(await t.loginAsAdmin());
    fakeEmails(t.app).reset();
  });

  const send = (key = 'order-paid:ORD-1') =>
    t.app.get(EmailsService).enqueue({
      key,
      to: 'sara@shop.test',
      template: 'order-paid',
      params: { name: 'Sara', orderNumber: 'ORD-1', total: 5000 },
    });
  const failed = () =>
    t.http().get('/admin/jobs/failed').set(admin).expect(200);

  it('a temporary failure is retried (with backoff) until it works', async () => {
    fakeEmails(t.app).failNext(2); // SMTP timeouts
    await send();
    await drainQueues(t.app);

    expect(fakeEmails(t.app).attempts).toBe(3);
    expect(fakeEmails(t.app).sent).toHaveLength(1);
    expect((await failed()).body.data).toEqual([]);
  });

  it('after the last attempt the job is a dead letter, listed for the admin', async () => {
    fakeEmails(t.app).failNext(6);
    await send();
    await drainQueues(t.app);

    expect(fakeEmails(t.app).attempts).toBe(6); // 1 try + 5 retries
    expect((await failed()).body.data).toEqual([
      expect.objectContaining({
        queue: EMAILS_QUEUE,
        id: 'order-paid_ORD-1',
        name: 'send',
        attemptsMade: 6,
        failedReason: 'SMTP timeout',
      }),
    ]);
  });

  it('a permanent error (mailbox does not exist) is not retried', async () => {
    fakeEmails(t.app).failNext(
      1,
      new PermanentEmailError('550 5.1.1 mailbox unavailable'),
    );
    await send();
    await drainQueues(t.app);

    expect(fakeEmails(t.app).attempts).toBe(1);
    const [dead] = (await failed()).body.data;
    expect(dead.failedReason).toContain('550');
  });

  it('the admin retries a dead letter once the problem is fixed', async () => {
    fakeEmails(t.app).failNext(6);
    await send();
    await drainQueues(t.app);

    await t
      .http()
      .post(`/admin/jobs/${EMAILS_QUEUE}/order-paid_ORD-1/retry`)
      .set(admin)
      .expect(200);
    await drainQueues(t.app);

    expect(fakeEmails(t.app).sent).toHaveLength(1);
    expect((await failed()).body.data).toEqual([]);
  });

  it('retrying a job that did not fail is a 409, an unknown one a 404', async () => {
    await send();
    await drainQueues(t.app);
    await t
      .http()
      .post(`/admin/jobs/${EMAILS_QUEUE}/order-paid_ORD-1/retry`)
      .set(admin)
      .expect(409);
    await t
      .http()
      .post(`/admin/jobs/${EMAILS_QUEUE}/nope/retry`)
      .set(admin)
      .expect(404);
    await t.http().get('/admin/jobs/nope-queue/x').set(admin).expect(404);
  });

  it('queues and failed jobs are admin only', async () => {
    const shopper = await registerShopper(t);
    await t
      .http()
      .get('/admin/jobs/failed')
      .set(bearer(shopper.token))
      .expect(403);
  });

  it('shows the counts per queue', async () => {
    fakeEmails(t.app).failNext(6);
    await send();
    await drainQueues(t.app);
    const res = await t.http().get('/admin/jobs').set(admin).expect(200);
    expect(res.body.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ queue: EMAILS_QUEUE, failed: 1, waiting: 0 }),
      ]),
    );
  });

  describe('idempotent consumer', () => {
    it('adding the same email twice keeps one job (job id = key)', async () => {
      await send();
      await send();
      await drainQueues(t.app);
      expect(fakeEmails(t.app).sent).toHaveLength(1);
    });

    it('a second job for an email already sent (history expired, or a crash before "done") sends nothing', async () => {
      await send();
      await drainQueues(t.app);
      // Same key, a different job: what a retry after a crash looks like.
      await queueOf(t.app, EMAILS_QUEUE).add(
        'send',
        {
          key: 'order-paid:ORD-1',
          to: 'sara@shop.test',
          template: 'order-paid',
          params: { name: 'Sara', orderNumber: 'ORD-1', total: 5000 },
        },
        { jobId: 'another-job' },
      );
      await drainQueues(t.app);

      expect(fakeEmails(t.app).sent).toHaveLength(1);
      expect(await t.getModel('EmailLog').countDocuments()).toBe(1);
    });
  });
});
