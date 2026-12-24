import { EmailsService } from '../src/emails/emails.service';
import { EmailProcessor } from '../src/emails/email.processor';
import { createTestApp, type TestContext } from './utils/test-app';
import { drainQueues, fakeEmails } from './utils/jobs';

/** Phase 5, Steps 1-2: emails leave the request through a queue. */
describe('Email queue (e2e)', () => {
  let t: TestContext;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await t.resetDb();
    fakeEmails(t.app).reset();
  });

  it('a queued email is sent by the worker, not by the caller', async () => {
    const emails = t.app.get(EmailsService);
    await emails.enqueue({
      key: 'welcome-1',
      to: 'sara@shop.test',
      template: 'order-confirmed',
      params: { name: 'Sara', orderNumber: 'ORD-2026-000001', total: 123450 },
    });
    await drainQueues(t.app);

    const sent = fakeEmails(t.app).sent;
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: 'sara@shop.test' });
    expect(sent[0].subject).toContain('ORD-2026-000001');
    expect(sent[0].text).toContain('1,234.50 جنيه'); // piasters -> pounds
  });

  it('escapes customer-controlled text in the HTML', async () => {
    await t.app.get(EmailsService).enqueue({
      key: 'xss-1',
      to: 'x@shop.test',
      template: 'order-confirmed',
      params: {
        name: '<img src=x onerror=alert(1)>',
        orderNumber: 'N',
        total: 1,
      },
    });
    await drainQueues(t.app);
    const [email] = fakeEmails(t.app).sent;
    expect(email.html).not.toContain('<img');
    expect(email.html).toContain('&lt;img');
  });

  describe('with APP_ROLE=api', () => {
    let api: TestContext;
    beforeAll(async () => {
      api = await createTestApp({ role: 'api' });
    });
    afterAll(() => api.close());

    it('adds jobs but doesn`t run them; the worker process does', async () => {
      await api.app.get(EmailsService).enqueue({
        key: 'api-only-1',
        to: 'x@shop.test',
        template: 'order-confirmed',
        params: { name: 'X', orderNumber: 'N', total: 1 },
      });
      expect(api.app.get(EmailProcessor).worker.isRunning()).toBe(false);
      expect(t.app.get(EmailProcessor).worker.isRunning()).toBe(true);
      await drainQueues(t.app); // ...and that one sends it
      expect(fakeEmails(t.app).sent).toHaveLength(1);
    });
  });
});
