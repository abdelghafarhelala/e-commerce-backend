import { createTestApp, type TestContext } from './utils/test-app';
import { registerShopper } from './utils/users';

const ROUNDS = 20;

/**
 * Phase 8, Step 2: the clock must not tell which emails have an account.
 * Unknown email vs real email + wrong password: same answer AND same time.
 */
describe('Login timing (e2e)', () => {
  let t: TestContext;

  beforeAll(async () => {
    t = await createTestApp();
    await t.resetDb();
  });
  afterAll(() => t.close());

  const timedLogin = async (email: string) => {
    const start = performance.now();
    const res = await t
      .http()
      .post('/auth/login')
      .send({ email, password: 'wrong-password' });
    return { ms: performance.now() - start, res };
  };

  it('an unknown email takes as long as a real one with a wrong password', async () => {
    // One account per try: the "5 failures per IP + email" limit never triggers.
    const real: string[] = [];
    for (let i = 0; i < ROUNDS + 2; i++) {
      real.push((await registerShopper(t)).email);
    }
    const unknown = (i: number) => `nobody${i}@test.com`;

    // Warm up (first requests are slower: connections, JIT).
    await timedLogin(real[ROUNDS]);
    await timedLogin(unknown(ROUNDS));

    const known: number[] = [];
    const missing: number[] = [];
    for (let i = 0; i < ROUNDS; i++) {
      // Taking turns, so a slow moment of the computer hits both sides.
      const a = await timedLogin(real[i]);
      const b = await timedLogin(unknown(i));
      expect(a.res.status).toBe(401);
      expect(b.res.status).toBe(401);
      expect(b.res.body).toEqual(a.res.body); // same answer too
      known.push(a.ms);
      missing.push(b.ms);
    }

    const avg = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
    const ratio = avg(missing) / avg(known);
    console.log(
      `login timing: real email ${avg(known).toFixed(1)} ms, ` +
        `unknown email ${avg(missing).toFixed(1)} ms, ratio ${ratio.toFixed(2)}`,
    );
    // Measuring coverage adds bookkeeping to every line that runs, and not
    // evenly: the ratio went to 1.47 under `test:cov:all` but is 0.98-1.01
    // without it. A time comparison means nothing then (Phase 10, Step 1).
    if (process.env.MEASURING_COVERAGE) {
      return;
    }
    expect(ratio).toBeGreaterThan(0.8);
    expect(ratio).toBeLessThan(1.25);
  });
});
