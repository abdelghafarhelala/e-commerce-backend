import { Controller, Get, Logger, Req } from '@nestjs/common';
import type { Request } from 'express';
import { setupQueueDashboard } from '../src/jobs/queue-dashboard';
import { setupSwagger } from '../src/swagger';
import { createTestApp, type TestContext } from './utils/test-app';

/** Test-only routes: show what the app thinks the client IP is, and crash. */
@Controller('test-probe')
class ProbeController {
  @Get('ip')
  ip(@Req() req: Request) {
    return { ip: req.ip };
  }

  @Get('crash')
  crash(): never {
    // Like a real bug: an internal detail inside the error message.
    throw new Error('connection to mongo://secret-host failed');
  }
}

const DASHBOARD_PASSWORD = 'a-long-dashboard-password';
const basic = `Basic ${Buffer.from(`admin:${DASHBOARD_PASSWORD}`).toString('base64')}`;

/**
 * Code written inside the page (a <script> with no src). A strict policy
 * blocks it. JSON data blocks (type="application/json") never run: skipped.
 */
const inlineScripts = (html: string) =>
  [...html.matchAll(/<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/g)]
    .filter((m) => !/type=["']application\/json["']/.test(m[1]))
    .map((m) => m[2].trim())
    .filter(Boolean);

/** The script-src (or default-src) part of a Content-Security-Policy. */
const scriptSrc = (csp: string) =>
  csp
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith('script-src ')) ??
  csp
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith('default-src '))!;

/** Phase 8, Step 0: safer defaults. */
describe('Security defaults (e2e)', () => {
  let t: TestContext;

  beforeAll(async () => {
    t = await createTestApp({
      controllers: [ProbeController],
      beforeInit: (app) => {
        setupSwagger(app);
        setupQueueDashboard(app, DASHBOARD_PASSWORD);
      },
    });
  });
  afterAll(() => t.close());

  describe('security headers (helmet)', () => {
    it('adds the browser safety headers to API answers', async () => {
      const res = await t.http().get('/store/products').expect(200);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['strict-transport-security']).toContain('max-age=');
      expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
      expect(res.headers['content-security-policy']).toContain(
        "frame-ancestors 'self'",
      );
      expect(res.headers['referrer-policy']).toBe('no-referrer');
    });

    it('does not say which framework we use (no X-Powered-By)', async () => {
      const res = await t.http().get('/store/products').expect(200);
      expect(res.headers['x-powered-by']).toBeUndefined();
    });

    it('adds them to error answers too', async () => {
      const res = await t.http().get('/no-such-route').expect(404);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-powered-by']).toBeUndefined();
    });

    it('keeps CORS working with helmet on', async () => {
      const res = await t
        .http()
        .options('/store/products')
        .set('Origin', 'http://localhost:5555')
        .set('Access-Control-Request-Method', 'GET');
      expect(res.headers['access-control-allow-origin']).toBe(
        'http://localhost:5555',
      );
    });
  });

  describe('pages that run scripts still work', () => {
    // Checked by hand in a browser too: both pages work, no CSP errors.
    // If a library update adds code inside the page, these tests fail, and
    // the page would be blank: relax the policy for that page only.
    it('/docs (Swagger UI) loads, with only scripts from our own site', async () => {
      const page = await t.http().get('/docs').redirects(1).expect(200);
      expect(page.text).toContain('swagger-ui');
      expect(inlineScripts(page.text)).toEqual([]);
      const csp = page.headers['content-security-policy'];
      expect(scriptSrc(csp)).toBe("script-src 'self'");
      await t.http().get('/docs/swagger-ui-init.js').expect(200);
    });

    it('the queue dashboard loads, with only scripts from our own site', async () => {
      const page = await t
        .http()
        .get('/admin/queues')
        .set('Authorization', basic)
        .expect(200);
      expect(page.text).toContain('<html');
      expect(inlineScripts(page.text)).toEqual([]);
      const csp = page.headers['content-security-policy'];
      expect(scriptSrc(csp)).toBe("script-src 'self'");
    });
  });

  describe('the client IP (TRUST_PROXY off by default)', () => {
    it('ignores a faked X-Forwarded-For header', async () => {
      const res = await t
        .http()
        .get('/test-probe/ip')
        .set('X-Forwarded-For', '203.0.113.7')
        .expect(200);
      expect(res.body.data.ip).not.toBe('203.0.113.7');
      expect(res.body.data.ip).toMatch(/127\.0\.0\.1/);
    });
  });

  describe('unexpected errors', () => {
    let logged: jest.SpyInstance;
    beforeEach(() => {
      logged = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
    });
    afterEach(() => logged.mockRestore());

    it('answer a short 500 that hides the details', async () => {
      const res = await t.http().get('/test-probe/crash').expect(500);
      expect(res.body).toEqual({
        statusCode: 500,
        message: 'Internal server error',
        data: null,
      });
      expect(JSON.stringify(res.body)).not.toContain('secret-host');
    });

    it('are logged once, with the method, the path and the stack', async () => {
      await t.http().get('/test-probe/crash?token=abc123').expect(500);
      expect(logged).toHaveBeenCalledTimes(1);
      const [message, stack] = logged.mock.calls[0] as [string, string];
      expect(message).toContain('GET /v1/test-probe/crash');
      expect(message).toContain('secret-host');
      expect(stack).toContain('ProbeController.crash');
      // The query string can hold tokens (reset links): never logged.
      expect(message).not.toContain('abc123');
    });

    it('normal errors (404, 400) are not logged as crashes', async () => {
      await t.http().get('/no-such-route').expect(404);
      await t.http().post('/auth/login').send({}).expect(400);
      expect(logged).not.toHaveBeenCalled();
    });
  });
});
