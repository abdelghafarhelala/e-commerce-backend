import { AuthService } from '../src/auth/auth.service';
import { GoogleClient } from '../src/auth/google-client';
import { PasswordResetService } from '../src/auth/password-reset.service';
import { createTestApp, type TestContext, ADMIN } from './utils/test-app';
import { shopHelpers } from './utils/shop';
import {
  bearer,
  registerShopper,
  shopperSignUp,
  validAddress,
} from './utils/users';

/** Website, Step 16. Only Google itself is pretended. */
describe('Login with Google (e2e)', () => {
  let t: TestContext;
  let google: jest.SpyInstance;
  /** What Google says about whoever is at its page. */
  let person: Record<string, unknown>;
  const body = {
    code: 'a-code',
    codeVerifier: 'v'.repeat(43),
    redirectUri: 'http://localhost:3000/api/account/google/back',
    nonce: 'n'.repeat(32),
  };

  const realFetch = globalThis.fetch;
  const token = (claims: object) =>
    `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
  const answer = (json: object, status = 200) =>
    google.mockImplementation((url: any, init: any) =>
      String(url).includes('googleapis.com/token')
        ? Promise.resolve(Response.json(json, { status }))
        : realFetch(url, init),
    );

  beforeAll(async () => {
    t = await createTestApp();
    // The rule "one Google account, one customer" lives in an index.
    await t.getModel('User').init();
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await t.resetDb();
    google = jest.spyOn(globalThis, 'fetch');
    person = {
      iss: 'https://accounts.google.com',
      aud: 'shop.apps.googleusercontent.com',
      exp: Math.floor(Date.now() / 1000) + 3600,
      nonce: body.nonce,
      sub: 'google-1',
      email: 'Mona@gmail.com',
      email_verified: true,
      name: 'Mona Ali',
    };
  });
  afterEach(() => google.mockRestore());

  const enter = (claims: object = {}) => {
    answer({ id_token: token({ ...person, ...claims }) });
    return t.http().post('/auth/google').send(body);
  };
  const users = () => t.getModel<any>('User');
  const me = (accessToken: string) =>
    t.http().get('/users/me').set(bearer(accessToken));

  it('the page asks whether it is on, and for our public id', async () => {
    const res = await t.http().get('/auth/google').expect(200);
    expect(res.body.data).toEqual({
      clientId: 'shop.apps.googleusercontent.com',
    });
  });

  it('a new customer: an account without password and phone, email proven', async () => {
    const res = await enter().expect(200);
    const { accessToken, refreshToken, user } = res.body.data;
    expect(refreshToken).toBeTruthy();
    expect(user).toMatchObject({
      email: 'mona@gmail.com',
      name: 'Mona Ali',
      phone: null,
      role: 'user',
    });
    expect(user.emailVerifiedAt).toBeTruthy();
    expect(user).not.toHaveProperty('googleId');
    expect(user).not.toHaveProperty('password');
    await me(accessToken).expect(200);
    // Nothing to confirm, so no email about it.
    expect(await t.getModel('OutboxMessage').countDocuments()).toBe(0);

    const [, init] = google.mock.calls.find(([url]) =>
      String(url).includes('googleapis.com/token'),
    )!;
    expect(Object.fromEntries(init.body)).toEqual({
      grant_type: 'authorization_code',
      code: body.code,
      code_verifier: body.codeVerifier,
      redirect_uri: body.redirectUri,
      client_id: 'shop.apps.googleusercontent.com',
      client_secret: 'a-pretend-secret',
    });
  });

  it('comes back to the same account, also with a new email at Google', async () => {
    const first = await enter().expect(200);
    const again = await enter({ email: 'mona.new@gmail.com' }).expect(200);
    expect(again.body.data.user.id).toBe(first.body.data.user.id);
    expect(await users().countDocuments()).toBe(1);
  });

  it('two taps at once make one account', async () => {
    const both = await Promise.all([enter(), enter()]);
    expect(both.map(({ status }) => status)).toEqual([200, 200]);
    expect(await users().countDocuments()).toBe(1);
  });

  it('the other tap made the account between our two questions', async () => {
    const first = await enter().expect(200);
    // As it was a moment before: nobody with this Google account yet.
    const looked = jest
      .spyOn(users(), 'findOne')
      .mockReturnValueOnce({ exec: () => Promise.resolve(null) } as any);
    try {
      const second = await enter().expect(200);
      expect(second.body.data.user.id).toBe(first.body.data.user.id);
    } finally {
      looked.mockRestore();
    }
  });

  it('joins the account with the same proven email: the password still works', async () => {
    const shopper = shopperSignUp();
    const { user } = await t.app
      .get(AuthService)
      .register({ ...shopper, email: 'mona@gmail.com' }, {});
    await users().updateOne({ _id: user._id }, { emailVerifiedAt: new Date() });

    const res = await enter().expect(200);
    expect(res.body.data.user).toMatchObject({
      id: String(user._id),
      name: shopper.name,
      phone: shopper.phone,
    });
    await t
      .http()
      .post('/auth/login')
      .send({ email: 'mona@gmail.com', password: shopper.password })
      .expect(200);
  });

  it('a stranger who signed up with her email before her is thrown out', async () => {
    const shopper = { ...shopperSignUp(), email: 'mona@gmail.com' };
    const stranger = await t.app.get(AuthService).register(shopper, {});
    // Tokens and "revoked since" are compared in milliseconds.
    await new Promise((resolve) => setTimeout(resolve, 5));

    const res = await enter().expect(200);
    expect(res.body.data.user.emailVerifiedAt).toBeTruthy();
    await me(res.body.data.accessToken).expect(200);
    await me(stranger.accessToken).expect(401);
    await t
      .http()
      .post('/auth/refresh')
      .send({ refreshToken: stranger.refreshToken })
      .expect(401);
    await t
      .http()
      .post('/auth/login')
      .send({ email: shopper.email, password: shopper.password })
      .expect(401);
  });

  it("another company's mailbox: Google can't speak for it, so the password", async () => {
    const { email } = await registerShopper(t);
    const res = await enter({ email }).expect(409);
    expect(res.body.code).toBe('USE_PASSWORD');
    // A company that has its mail at Google is fine.
    await enter({ email, hd: 'test.com' }).expect(200);
    // And a new address makes a new account.
    await enter({ sub: 'google-2', email: 'new@outlook.com' }).expect(200);
  });

  it('an account joined to one Google account is not given to another', async () => {
    await enter().expect(200);
    const res = await enter({ sub: 'google-2' }).expect(409);
    expect(res.body.code).toBe('USE_PASSWORD');
  });

  it('never for the team', async () => {
    await t.loginAsAdmin();
    const res = await enter({ email: ADMIN.email, hd: 'test.com' }).expect(403);
    expect(res.body.code).toBe('STAFF_USE_PASSWORD');
    // Also not somebody who joined the team later.
    await enter().expect(200);
    await users().updateOne({ email: 'mona@gmail.com' }, { role: 'admin' });
    await enter().expect(403);
  });

  it('a blocked customer stays out', async () => {
    await enter().expect(200);
    await users().updateOne({}, { blockedAt: new Date() });
    const res = await enter().expect(403);
    expect(res.body.code).toBe('ACCOUNT_BLOCKED');
  });

  it.each([
    ['another app', { aud: 'evil.apps.googleusercontent.com' }],
    ['another login', { nonce: 'x'.repeat(32) }],
    ['too old', { exp: 1000 }],
    ['not from Google', { iss: 'https://evil.example' }],
    ['nobody', { sub: undefined }],
  ])('refuses an answer that is wrong: %s', async (_why, claims) => {
    const res = await enter(claims).expect(400);
    expect(res.body.code).toBe('GOOGLE_FAILED');
    expect(await users().countDocuments()).toBe(0);
  });

  it('refuses an email that Google did not check', async () => {
    const res = await enter({ email_verified: false }).expect(403);
    expect(res.body.code).toBe('GOOGLE_EMAIL_NOT_VERIFIED');
  });

  it('a used code, and a Google that is down', async () => {
    const ask = () => t.http().post('/auth/google').send(body);
    answer({ error: 'invalid_grant' }, 400);
    expect((await ask().expect(400)).body.code).toBe('GOOGLE_FAILED');
    answer({}, 503);
    expect((await ask().expect(502)).body.code).toBe('GOOGLE_UNREACHABLE');
    google.mockRejectedValue(new Error('no internet'));
    await ask().expect(502);
  });

  it('refuses a body that makes no sense', async () => {
    for (const wrong of [
      { code: '' },
      { codeVerifier: 'short' },
      { redirectUri: 'javascript:alert(1)' },
      { nonce: undefined },
    ]) {
      await t
        .http()
        .post('/auth/google')
        .send({ ...body, ...wrong })
        .expect(400);
    }
  });

  it('without the two settings there is no such login', async () => {
    const client = t.app.get(GoogleClient);
    const { clientId } = client;
    Object.assign(client, { clientId: null });
    const options = await t.http().get('/auth/google').expect(200);
    expect(options.body.data).toEqual({ clientId: null });
    const res = await t.http().post('/auth/google').send(body).expect(404);
    expect(res.body.code).toBe('GOOGLE_OFF');
    Object.assign(client, { clientId });
  });

  it('"forgot password" gives them a password; Google still works', async () => {
    const { user } = (await enter().expect(200)).body.data;
    const resets = t.app.get(PasswordResetService);
    const link = await resets.issue(user.email);
    const token = new URL(link!.resetUrl).searchParams.get('token')!;
    await resets.reset(token, 'Teddy-bear-77');
    await t
      .http()
      .post('/auth/login')
      .send({ email: user.email, password: 'Teddy-bear-77' })
      .expect(200);
    await enter().expect(200);
  });

  it('deleting: needs a password first; afterwards Google makes a new account', async () => {
    const { accessToken, user } = (await enter().expect(200)).body.data;
    const res = await t
      .http()
      .delete('/users/me')
      .set(bearer(accessToken))
      .send({ password: 'whatever1' })
      .expect(409);
    expect(res.body.code).toBe('NO_PASSWORD');

    const admin = await t.loginAsAdmin();
    await t.http().delete(`/users/${user.id}`).set(bearer(admin)).expect(200);
    const next = await enter().expect(200);
    expect(next.body.data.user.id).not.toBe(user.id);
  });

  describe('her phone: from the first order that is for herself', () => {
    let shop: ReturnType<typeof shopHelpers>;
    let accessToken: string;
    let variantId: string;
    beforeEach(async () => {
      shop = shopHelpers(t);
      await shop.init();
      ({ variantId } = await shop.product());
      ({ accessToken } = (await enter().expect(200)).body.data);
    });

    const order = async (phone: string, body: object = {}, extra = 0) => {
      const address = await t
        .http()
        .post('/addresses')
        .set(bearer(accessToken))
        .send({ ...validAddress(), phone })
        .expect(201);
      await shop.addToCart(accessToken, variantId);
      return shop.checkout(accessToken, {
        addressId: address.body.data.id,
        expectedTotal: (await shop.shownTotal(accessToken)) + extra,
        ...body,
      });
    };
    const phone = async () => (await me(accessToken)).body.data.phone;

    it('is saved once, and never replaced', async () => {
      expect((await order('01012345678', { expectedTotal: 1 })).status).toBe(
        409,
      );
      expect(await phone()).toBeNull(); // no order, no phone
      expect((await order('01012345678')).status).toBe(201);
      expect(await phone()).toBe('01012345678');
      expect((await order('01112345678')).status).toBe(201);
      expect(await phone()).toBe('01012345678');
    });

    it('not from a gift: that may be the phone of who gets it', async () => {
      await t
        .http()
        .put('/admin/settings')
        .set(shop.admin())
        .send({ giftWrapPrice: 2500 })
        .expect(200);
      const gift = await order('01212345678', { giftWrap: {} }, 2500);
      expect(gift.status).toBe(201);
      expect(await phone()).toBeNull();
    });
  });
});
