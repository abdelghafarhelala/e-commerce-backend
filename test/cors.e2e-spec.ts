import { createTestApp, TestContext } from './utils/test-app';

/** Browser CORS preflight: "may <origin> call GET /products?" */
const preflight = (t: TestContext, origin: string) =>
  t
    .http()
    .options('/products')
    .set('Origin', origin)
    .set('Access-Control-Request-Method', 'GET');

describe('CORS (e2e) — bug 1.5', () => {
  let t: TestContext;

  beforeAll(async () => {
    process.env.CORS_ORIGINS = 'https://admin.example.com';
    t = await createTestApp();
  });
  afterAll(() => t.close());

  it('does NOT allow an unknown website', async () => {
    const res = await preflight(t, 'https://evil.example');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('allows an origin from CORS_ORIGINS', async () => {
    const res = await preflight(t, 'https://admin.example.com');
    expect(res.headers['access-control-allow-origin']).toBe(
      'https://admin.example.com',
    );
    expect(res.headers['access-control-allow-credentials']).toBe('true');
  });

  it('allows any localhost port outside production (Flutter web dev)', async () => {
    const res = await preflight(t, 'http://localhost:54321');
    expect(res.headers['access-control-allow-origin']).toBe(
      'http://localhost:54321',
    );
  });
});
