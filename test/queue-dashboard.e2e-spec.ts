import { setupQueueDashboard } from '../src/jobs/queue-dashboard';
import { createTestApp, type TestContext } from './utils/test-app';

/** Phase 5, Step 11: Bull Board, behind a password (it can retry/delete jobs). */
describe('Queue dashboard (e2e)', () => {
  const password = 'a-long-dashboard-password';
  let t: TestContext;
  let off: TestContext;

  beforeAll(async () => {
    t = await createTestApp({
      beforeInit: (app) => setupQueueDashboard(app, password),
    });
    off = await createTestApp({
      beforeInit: (app) => setupQueueDashboard(app, undefined),
    });
  });
  afterAll(async () => {
    await off.close();
    await t.close();
  });

  const basic = (user: string, pass: string) =>
    `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;

  it('asks for a password', async () => {
    const res = await t.http().get('/admin/queues').expect(401);
    expect(res.headers['www-authenticate']).toContain('Basic');
    await t
      .http()
      .get('/admin/queues')
      .set('Authorization', basic('admin', 'wrong'))
      .expect(401);
  });

  it('shows the dashboard with the right password', async () => {
    const res = await t
      .http()
      .get('/admin/queues')
      .set('Authorization', basic('admin', password))
      .expect(200);
    expect(res.text).toContain('<html');
    const api = await t
      .http()
      .get('/admin/queues/api/queues')
      .set('Authorization', basic('admin', password))
      .expect(200);
    expect(api.body.queues.map((q: any) => q.name).sort()).toEqual([
      'emails',
      'events',
      'images',
      'maintenance',
    ]);
  });

  it('does not exist at all without QUEUE_DASHBOARD_PASSWORD', async () => {
    await off.http().get('/admin/queues').expect(404);
  });
});
