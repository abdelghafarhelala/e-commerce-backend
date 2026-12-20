import './utils/trust-one-proxy'; // must stay the first import
import { Controller, Get, Req } from '@nestjs/common';
import type { Request } from 'express';
import { createTestApp, type TestContext } from './utils/test-app';

@Controller('test-probe')
class ProbeController {
  @Get('ip')
  ip(@Req() req: Request) {
    return { ip: req.ip };
  }
}

/**
 * Phase 8, Step 0: behind ONE proxy (a load balancer), the real client IP is
 * the last address that proxy added to X-Forwarded-For. Its own file: config
 * is read once per test file.
 */
describe('TRUST_PROXY=1 (e2e)', () => {
  let t: TestContext;

  beforeAll(async () => {
    t = await createTestApp({ controllers: [ProbeController] });
  });
  afterAll(() => t.close());

  it('uses the address the proxy added', async () => {
    const res = await t
      .http()
      .get('/test-probe/ip')
      .set('X-Forwarded-For', '203.0.113.7')
      .expect(200);
    expect(res.body.data.ip).toBe('203.0.113.7');
  });

  it('trusts only ONE hop: a fake address sent by the client is skipped', async () => {
    // The client sent "6.6.6.6"; the proxy appended the real one.
    const res = await t
      .http()
      .get('/test-probe/ip')
      .set('X-Forwarded-For', '6.6.6.6, 203.0.113.7')
      .expect(200);
    expect(res.body.data.ip).toBe('203.0.113.7');
  });
});
