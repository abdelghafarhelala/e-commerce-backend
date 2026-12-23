import { PROXY_SECRET } from './utils/web-proxy-secret'; // must stay the first import
import { Controller, Get, Req } from '@nestjs/common';
import type { Request } from 'express';
import { RATE_LIMITS } from '../src/common/rate-limit/rate-limits';
import { createTestApp, type TestContext } from './utils/test-app';

@Controller('test-probe')
class ProbeController {
  @Get('ip')
  ip(@Req() req: Request) {
    return { ip: req.ip, headers: Object.keys(req.headers) };
  }
}

/**
 * The dashboard online: browser -> Cloudflare (our Worker) -> the host's proxy
 * -> this app. Only the Worker knows the secret, so only its word counts.
 */
describe('WEB_PROXY_SECRET: the visitor behind our own web site (e2e)', () => {
  let t: TestContext;
  const VISITOR = '203.0.113.7';
  const WORKER = '198.51.100.1'; // what the host's proxy sees

  beforeAll(async () => {
    t = await createTestApp({ controllers: [ProbeController] });
  });
  afterAll(() => t.close());
  beforeEach(() => t.resetDb()); // also empties every rate counter

  const ask = async (headers: Record<string, string>) => {
    const res = await t
      .http()
      .get('/test-probe/ip')
      .set({ 'X-Forwarded-For': WORKER, ...headers })
      .expect(200);
    return res.body.data as { ip: string; headers: string[] };
  };

  it.each([VISITOR, '2001:db8::7'])('believes our own site: %s', async (ip) => {
    const seen = await ask({
      'X-Proxy-Secret': PROXY_SECRET,
      'X-Visitor-IP': ip,
    });
    expect(seen.ip).toBe(ip);
  });

  it.each([
    ['no secret', {}],
    ['a wrong secret', { 'X-Proxy-Secret': 'x'.repeat(PROXY_SECRET.length) }],
    ['a shorter secret', { 'X-Proxy-Secret': 'x' }],
  ])('ignores a stranger who says who they are: %s', async (_, headers) => {
    const seen = await ask({ 'X-Visitor-IP': VISITOR, ...headers });
    expect(seen.ip).toBe(WORKER);
  });

  it.each(['', 'not-an-address', `${VISITOR}, 6.6.6.6`])(
    'keeps the connection’s address when the visitor’s is no address: "%s"',
    async (ip) => {
      const seen = await ask({
        'X-Proxy-Secret': PROXY_SECRET,
        'X-Visitor-IP': ip,
      });
      expect(seen.ip).toBe(WORKER);
    },
  );

  it('the secret goes no further: not to the code, logs or crash reports', async () => {
    const seen = await ask({
      'X-Proxy-Secret': PROXY_SECRET,
      'X-Visitor-IP': VISITOR,
    });
    expect(seen.headers).not.toContain('x-proxy-secret');
  });

  it('counts the limits per visitor, not for all of them together', async () => {
    // The form is empty, so no account is made. The limit counts it anyway.
    const register = async (ip: string) => {
      const res = await t
        .http()
        .post('/auth/register')
        .set({
          'X-Forwarded-For': WORKER,
          'X-Proxy-Secret': PROXY_SECRET,
          'X-Visitor-IP': ip,
        })
        .send({});
      return res.status;
    };
    for (let i = 0; i < RATE_LIMITS.register.limit; i++) {
      expect(await register('203.0.113.20')).toBe(400);
    }
    expect(await register('203.0.113.20')).toBe(429);
    expect(await register('203.0.113.21')).toBe(400);
  });
});
