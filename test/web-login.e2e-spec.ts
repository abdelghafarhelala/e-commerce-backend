import { ConfigService } from '@nestjs/config';
import { Session } from '../src/auth/schemas/session.schema';
import { ADMIN, createTestApp, TestContext } from './utils/test-app';
import { bearer } from './utils/users';

const WEB = { 'X-Web-Client': '1' };

/**
 * Logins from a web page: the refresh token lives in a cookie that page
 * scripts can't read, and is never in the JSON. The mobile routes
 * (/auth/login, /auth/refresh) are tested in sessions.e2e-spec.ts.
 */
describe('Web login (e2e)', () => {
  let t: TestContext;

  beforeAll(async () => {
    t = await createTestApp();
  });
  beforeEach(async () => {
    await t.resetDb();
    await t.loginAsAdmin();
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(() => t.close());

  const setCookie = (res: { headers: Record<string, unknown> }) =>
    ((res.headers['set-cookie'] as string[] | undefined) ?? [])[0] ?? '';
  /** What the browser would send back: "name=value". */
  const cookieOf = (res: { headers: Record<string, unknown> }) =>
    setCookie(res).split(';')[0];

  const login = (body: object = ADMIN) =>
    t.http().post('/auth/web/login').set(WEB).send(body);
  const refresh = (cookie: string) =>
    t.http().post('/auth/web/refresh').set(WEB).set('Cookie', cookie);
  const logout = (cookie: string) =>
    t.http().post('/auth/web/logout').set(WEB).set('Cookie', cookie);

  it('login: the refresh token is in a cookie, not in the JSON', async () => {
    const res = await login().expect(200);

    expect(Object.keys(res.body.data).sort()).toEqual(['accessToken', 'user']);
    expect(res.body.data.user.email).toBe(ADMIN.email);
    const cookie = setCookie(res);
    expect(cookie).toMatch(/^refresh_token=[\w-]{43};/);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
    expect(cookie).toContain('Path=/');
    expect(cookie).toContain(`Max-Age=${30 * 24 * 60 * 60}`);
    await t
      .http()
      .get('/users/me')
      .set(bearer(res.body.data.accessToken))
      .expect(200);
  });

  it('in production the cookie is https only, and tied to one host', async () => {
    const config = t.app.get(ConfigService);
    const get = config.get.bind(config) as (key: string) => unknown;
    jest
      .spyOn(config, 'get')
      .mockImplementation((key: string) =>
        key === 'NODE_ENV' ? 'production' : get(key),
      );

    const cookie = setCookie(await login().expect(200));

    expect(cookie).toMatch(/^__Host-refresh_token=/);
    expect(cookie).toContain('Secure');
    expect(cookie).not.toContain('Domain');
  });

  it('a wrong password: 401 and no cookie', async () => {
    const res = await login({ ...ADMIN, password: 'Wrong12345' }).expect(401);
    expect(setCookie(res)).toBe('');
  });

  it('wrong passwords are counted together with the mobile login', async () => {
    const wrong = { ...ADMIN, password: 'Wrong12345' };
    for (let i = 0; i < 5; i++) {
      await login(wrong).expect(401);
    }
    await login(wrong).expect(429);
    await t.http().post('/auth/login').send(wrong).expect(429);
  });

  it('refresh: a new access token and a new cookie; the old one is dead', async () => {
    const first = cookieOf(await login().expect(200));

    const res = await refresh(first).expect(200);

    expect(Object.keys(res.body.data)).toEqual(['accessToken']);
    const second = cookieOf(res);
    expect(second).toMatch(/^refresh_token=/);
    expect(second).not.toBe(first);
    await refresh(second).expect(200);
  });

  it('a reload before the new cookie was saved: still logged in', async () => {
    const cookie = cookieOf(await login().expect(200));
    await refresh(cookie).expect(200); // the page was gone before the answer

    await refresh(cookie).expect(200);
  });

  it('refresh with a used cookie: 401, the cookie is removed, the family is revoked', async () => {
    const first = cookieOf(await login().expect(200));
    const second = cookieOf(await refresh(first).expect(200));
    await t
      .getModel<Session>(Session.name)
      .updateMany(
        { revokedAt: { $ne: null } },
        { revokedAt: new Date(Date.now() - 31_000) },
      );

    const res = await refresh(first).expect(401);

    expect(setCookie(res)).toMatch(/^refresh_token=;/);
    await refresh(second).expect(401);
  });

  it('refresh finds its cookie among others', async () => {
    const cookie = cookieOf(await login().expect(200));
    await refresh(`theme=dark; ${cookie}; x_refresh_token=no`).expect(200);
  });

  it('refresh without a cookie: 401, not a crash', async () => {
    await t.http().post('/auth/web/refresh').set(WEB).expect(401);
    await refresh('refresh_token=%E0%A4%A').expect(401);
  });

  it('logout: the session is over and the cookie is removed', async () => {
    const cookie = cookieOf(await login().expect(200));

    const res = await logout(cookie).expect(200);

    expect(setCookie(res)).toMatch(/^refresh_token=;/);
    await refresh(cookie).expect(401);
  });

  it('logout ends this browser only', async () => {
    const work = cookieOf(await login().expect(200));
    const home = cookieOf(await login().expect(200));

    await logout(work).expect(200);

    await refresh(home).expect(200);
  });

  it('logout works when already logged out', async () => {
    await t.http().post('/auth/web/logout').set(WEB).expect(200);
  });

  // CSRF: another website can make the browser send a request, but it can't
  // add our header without asking first (CORS), and we say no.
  it.each(['login', 'refresh', 'logout'])(
    '%s without the header: 403, and nothing happens',
    async (action) => {
      const cookie = cookieOf(await login().expect(200));

      const res = await t
        .http()
        .post(`/auth/web/${action}`)
        .set('Cookie', cookie)
        .send(ADMIN)
        .expect(403);

      expect(res.body.code).toBe('WEB_CLIENT_HEADER_REQUIRED');
      expect(setCookie(res)).toBe('');
      await refresh(cookie).expect(200);
    },
  );

  it('the mobile refresh never reads the cookie', async () => {
    const cookie = cookieOf(await login().expect(200));
    await t
      .http()
      .post('/auth/refresh')
      .set(WEB)
      .set('Cookie', cookie)
      .send({})
      .expect(400);
  });
});
