import { CURRENT_SECRET, PREVIOUS_SECRET } from './utils/two-jwt-keys';
import jwt from 'jsonwebtoken';
import { keyId } from '../src/auth/jwt-keys';
import { createTestApp, type TestContext } from './utils/test-app';
import { bearer, registerShopper } from './utils/users';

/**
 * Phase 8, Step 8.1: rotating the JWT key without logging anybody out.
 * Every token says which key signed it (`kid` in its header). The current
 * key signs; the previous one is still ACCEPTED for one token lifetime.
 */
describe('JWT keys (e2e)', () => {
  let t: TestContext;
  let shopper: Awaited<ReturnType<typeof registerShopper>>;

  beforeAll(async () => {
    t = await createTestApp();
    await t.resetDb();
    shopper = await registerShopper(t);
  });
  afterAll(() => t.close());

  /** The claims of the shopper's real token, signed however we like. */
  function forge(
    secret: string,
    options: jwt.SignOptions & { noKid?: boolean } = {},
  ) {
    const payload = {
      ...(jwt.decode(shopper.token) as Record<string, unknown>),
    };
    delete payload.exp; // set again below
    delete payload.iat;
    const { noKid, ...signOptions } = options;
    return jwt.sign(payload, secret, {
      algorithm: 'HS256',
      expiresIn: 900,
      ...(noKid ? {} : { keyid: keyId(secret) }),
      ...signOptions,
    });
  }
  const me = (token: string) => t.http().get('/users/me').set(bearer(token));

  it('new tokens are HS256 and carry the CURRENT key id', async () => {
    const header = jwt.decode(shopper.token, { complete: true })!.header;
    expect(header).toMatchObject({ alg: 'HS256', kid: keyId(CURRENT_SECRET) });
    await me(shopper.token).expect(200);
  });

  it('a token signed with the PREVIOUS key still works (nobody is logged out by a rotation)', async () => {
    await me(forge(PREVIOUS_SECRET)).expect(200);
  });

  it('a token from before key ids (no kid) is checked with the current key', async () => {
    await me(forge(CURRENT_SECRET, { noKid: true })).expect(200);
    await me(forge(PREVIOUS_SECRET, { noKid: true })).expect(401);
  });

  it('an unknown key: 401, with or without a known kid', async () => {
    const stranger = 'stranger-secret-0123456789abcdefghijklmn';
    await me(forge(stranger)).expect(401);
    await me(forge(stranger, { keyid: keyId(CURRENT_SECRET) })).expect(401);
    await me(forge(PREVIOUS_SECRET, { keyid: keyId(CURRENT_SECRET) })).expect(
      401,
    );
  });

  it('the algorithm is pinned: "none" and HS512 are refused', async () => {
    const unsigned = forge('', { algorithm: 'none' });
    expect(jwt.decode(unsigned, { complete: true })!.header.alg).toBe('none');
    await me(unsigned).expect(401);
    await me(forge(CURRENT_SECRET, { algorithm: 'HS512' })).expect(401);
  });

  it('a key id never gives the secret away (a short hash)', () => {
    const id = keyId(CURRENT_SECRET);
    expect(id).toMatch(/^[A-Za-z0-9_-]{8}$/);
    expect(CURRENT_SECRET).not.toContain(id);
    expect(keyId(PREVIOUS_SECRET)).not.toBe(id);
  });
});
