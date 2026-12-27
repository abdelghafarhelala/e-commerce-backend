import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';
import { ModulesContainer } from '@nestjs/core';
import { ROLES_KEY } from '../src/auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../src/auth/guards/optional-jwt-auth.guard';
import { RolesGuard } from '../src/auth/guards/roles.guard';
import { Role } from '../src/users/enums/role.enum';
import { createTestApp, type TestContext } from './utils/test-app';
import { bearer, registerShopper } from './utils/users';

type Access = 'public' | 'guest-or-user' | 'user' | 'admin' | 'BROKEN';

/**
 * Phase 8, Step 6.1: EVERY route, with who may call it. Adding a route
 * fails this test until it's added here: someone has to decide, on purpose.
 *
 * - public: anyone, no login (keep this list short, and say why)
 * - guest-or-user: works without a login, and per user with one (the cart)
 * - user: a logged-in user, any role
 * - admin: a logged-in admin
 */
const EXPECTED: Record<string, Access> = {
  // Public on purpose: signing up and in, links from emails, the shop.
  // Asked by the server platform, which has no account (Phase 11).
  'GET /health/live': 'public',
  'GET /health/ready': 'public',
  'POST /auth/register': 'public',
  'POST /auth/login': 'public',
  'GET /auth/google': 'public',
  'POST /auth/google': 'public', // the code from Google is the proof
  'POST /auth/refresh': 'public', // the refresh token in the body is the proof
  // Web pages (need the X-Web-Client header; the cookie is the proof).
  'POST /auth/web/login': 'public',
  'POST /auth/web/refresh': 'public',
  'POST /auth/web/logout': 'public',
  'POST /auth/forgot-password': 'public',
  'POST /auth/reset-password': 'public', // the token from the email is the proof
  'POST /auth/verify-email': 'public', // same
  'GET /store/products': 'public',
  'GET /store/products/suggest': 'public',
  'GET /store/products/:slug': 'public',
  'GET /store/filters': 'public',
  'GET /store/products/:slug/set': 'public',
  'POST /store/stock-alerts': 'public', // without an account too
  'GET /store/categories/tree': 'public',
  'GET /store/delivery': 'public',
  'GET /store/settings': 'public',
  'GET /store/banners': 'public',
  // Buying without an account: limits per visitor, mobile and size.
  'POST /checkout/guest': 'public', // the cart's token is the proof
  'GET /guest-orders/current': 'public', // the order's secret key is the proof
  'POST /guest-orders/current/pay': 'public', // same
  'POST /guest-orders/current/cancel': 'public', // same
  'GET /guest-orders/current/returns': 'public', // same
  'POST /guest-orders/current/returns': 'public', // same
  'POST /guest-orders/current/returns/:returnNumber/cancel': 'public', // same
  'POST /guest-orders/find': 'public', // order number + mobile, shows less
  'GET /store/products/:slug/reviews': 'public',
  'GET /store/products/:slug/reviews/summary': 'public',
  // Called by the payment provider: checked by its signature (HMAC) instead.
  'POST /payments/webhooks/:provider': 'public',
  'GET /payments/return': 'public',

  'GET /cart': 'guest-or-user',
  'POST /cart/items': 'guest-or-user',
  'PATCH /cart/items/:variantId': 'guest-or-user',
  'DELETE /cart/items/:variantId': 'guest-or-user',
  'DELETE /cart': 'guest-or-user',
  'POST /cart/coupon/preview': 'guest-or-user', // rate limited: 30 a minute

  'POST /auth/verify-email/resend': 'user',
  'POST /auth/logout': 'user',
  'POST /auth/logout-all': 'user',
  'GET /auth/sessions': 'user',
  'POST /cart/merge': 'user',
  'GET /users/me': 'user',
  'PATCH /users/me': 'user',
  'DELETE /users/me': 'user', // needs the password again
  'GET /addresses': 'user',
  'POST /addresses': 'user',
  'PATCH /addresses/:id': 'user',
  'DELETE /addresses/:id': 'user',
  'POST /addresses/:id/default': 'user',
  'GET /children': 'user',
  'POST /children': 'user',
  'PATCH /children/:id': 'user',
  'DELETE /children/:id': 'user',
  'PUT /children/:id/heights/today': 'user',
  'DELETE /children/:id/heights/:on': 'user',
  'GET /store/sizes': 'public',
  'GET /store/sizes/find': 'public',
  'POST /checkout': 'user',
  'GET /orders': 'user',
  'GET /orders/:orderNumber': 'user',
  'POST /orders/:orderNumber/cancel': 'user',
  'POST /orders/:orderNumber/pay': 'user',
  'GET /orders/:orderNumber/returns': 'user',
  'POST /orders/:orderNumber/returns': 'user',
  'POST /orders/:orderNumber/returns/:returnNumber/cancel': 'user',
  'POST /products/:productId/reviews': 'user', // buyers only: checked in the service
  'PATCH /reviews/:id': 'user', // the author only
  'DELETE /reviews/:id': 'user',
  'GET /users/me/reviews': 'user',
  'GET /users/me/wishlist': 'user',
  'GET /users/me/wishlist/ids': 'user',
  'PUT /users/me/wishlist/:productId': 'user',
  'DELETE /users/me/wishlist/:productId': 'user',
  // The admin catalog API. Before Phase 8 any logged-in user could read it,
  // drafts included (GET /products?status=draft). Shoppers use /store.
  'GET /admin/banners': 'admin',
  'POST /admin/banners': 'admin',
  'PATCH /admin/banners/:id': 'admin',
  'DELETE /admin/banners/:id': 'admin',
  'GET /attributes': 'admin',
  'GET /attributes/usage': 'admin',
  'GET /attributes/:id': 'admin',
  'GET /categories': 'admin',
  'GET /categories/tree': 'admin',
  'GET /categories/product-counts': 'admin',
  'GET /categories/:id': 'admin',
  'GET /products': 'admin',
  'GET /products/totals': 'admin',
  'GET /products/:id': 'admin',
  'POST /attributes': 'admin',
  'PATCH /attributes/:id': 'admin',
  'DELETE /attributes/:id': 'admin',
  'POST /attributes/:id/values': 'admin',
  'PATCH /attributes/:id/values/:key': 'admin',
  'PUT /attributes/:id/size-chart': 'admin',
  'DELETE /attributes/:id/values/:key': 'admin',
  'POST /categories': 'admin',
  'PATCH /categories/:id': 'admin',
  'DELETE /categories/:id': 'admin',
  'POST /products': 'admin',
  'PATCH /products/:id': 'admin',
  'DELETE /products/:id': 'admin',
  'POST /products/:id/variants': 'admin',
  'PATCH /products/:id/variants/:variantId': 'admin',
  'DELETE /products/:id/variants/:variantId': 'admin',
  'POST /products/variants/:variantId/inventory/adjust': 'admin',
  'GET /products/variants/:variantId/inventory/movements': 'admin',
  'POST /users': 'admin',
  'GET /users': 'admin',
  'GET /users/:id': 'admin',
  'PATCH /users/:id': 'admin',
  'DELETE /users/:id': 'admin',
  'GET /admin/delivery': 'admin',
  'PUT /admin/delivery': 'admin',
  'GET /admin/settings': 'admin',
  'GET /admin/stock-alerts': 'admin',
  'PUT /admin/settings': 'admin',
  'GET /admin/orders': 'admin',
  'GET /admin/orders/totals': 'admin',
  'GET /admin/orders/status-counts': 'admin',
  'GET /admin/orders/:orderNumber': 'admin',
  'PATCH /admin/orders/:orderNumber/status': 'admin',
  'POST /admin/orders/:orderNumber/refund': 'admin',
  'GET /admin/returns': 'admin',
  'GET /admin/returns/tab-counts': 'admin',
  'GET /admin/returns/:returnNumber': 'admin',
  'POST /admin/returns/:returnNumber/approve': 'admin',
  'POST /admin/returns/:returnNumber/reject': 'admin',
  'POST /admin/returns/:returnNumber/receive': 'admin',
  'POST /admin/returns/:returnNumber/refund': 'admin',
  'POST /admin/returns/:returnNumber/money-given': 'admin',
  'GET /admin/audit': 'admin',
  'GET /admin/audit/totals': 'admin',
  'GET /admin/audit/group-counts': 'admin',
  'GET /admin/audit/:id': 'admin',
  'GET /admin/jobs': 'admin',
  'GET /admin/jobs/failed': 'admin',
  'GET /admin/jobs/failed/counts': 'admin',
  'DELETE /admin/jobs/:queue/:id': 'admin',
  'GET /admin/jobs/:queue/:id': 'admin',
  'POST /admin/jobs/:queue/:id/retry': 'admin',
  'GET /admin/overview': 'admin',
  'GET /admin/users': 'admin',
  'GET /admin/users/totals': 'admin',
  'GET /admin/users/role-counts': 'admin',
  'GET /admin/users/:id': 'admin',
  'POST /admin/users/:id/block': 'admin',
  'POST /admin/users/:id/unblock': 'admin',
  'GET /admin/overview/charts': 'admin',
  'GET /admin/reports/daily/:date': 'admin',
  'POST /admin/reports/daily/:date': 'admin',
  'POST /admin/uploads': 'admin',
  'POST /admin/uploads/cleanup': 'admin',
  'POST /admin/uploads/:id/complete': 'admin',
  'GET /admin/uploads/:id': 'admin',
  'POST /admin/coupons': 'admin',
  'GET /admin/coupons': 'admin',
  'GET /admin/coupons/totals': 'admin',
  'GET /admin/coupons/state-counts': 'admin',
  'GET /admin/coupons/:id': 'admin',
  'PATCH /admin/coupons/:id': 'admin',
  'POST /admin/coupons/:id/deactivate': 'admin',
  'GET /admin/reviews': 'admin',
  'GET /admin/reviews/totals': 'admin',
  'GET /admin/reviews/status-counts': 'admin',
  'GET /admin/reviews/:id': 'admin',
  'POST /admin/reviews/:id/hide': 'admin',
  'POST /admin/reviews/:id/unhide': 'admin',
};

interface Route {
  key: string;
  method: string;
  path: string;
  access: Access;
}

const join = (...parts: (string | undefined)[]) =>
  '/' +
  parts
    .flatMap((p) => (p ?? '').split('/'))
    .filter(Boolean)
    .join('/');

/** Reads every controller method of the running app, and its guards. */
function listRoutes(t: TestContext): Route[] {
  const routes: Route[] = [];
  for (const module of t.app.get(ModulesContainer).values()) {
    for (const wrapper of module.controllers.values()) {
      const controller = wrapper.metatype as (new () => unknown) | null;
      if (!controller) continue;
      const base = Reflect.getMetadata(PATH_METADATA, controller) as string;
      const classGuards = (Reflect.getMetadata(GUARDS_METADATA, controller) ??
        []) as unknown[];
      const classRoles = Reflect.getMetadata(ROLES_KEY, controller) as
        Role[] | undefined;
      const proto = controller.prototype as Record<string, unknown>;
      for (const name of Object.getOwnPropertyNames(proto)) {
        const handler = proto[name];
        if (typeof handler !== 'function' || name === 'constructor') continue;
        const verb = Reflect.getMetadata(METHOD_METADATA, handler) as
          RequestMethod | undefined;
        if (verb === undefined) continue;
        const guards = [
          ...classGuards,
          ...((Reflect.getMetadata(GUARDS_METADATA, handler) ??
            []) as unknown[]),
        ];
        const roles =
          (Reflect.getMetadata(ROLES_KEY, handler) as Role[] | undefined) ??
          classRoles;
        const method = RequestMethod[verb];
        const path = join(
          base,
          Reflect.getMetadata(PATH_METADATA, handler) as string,
        );
        routes.push({
          key: `${method} ${path}`,
          method,
          path,
          access: classify(guards, roles),
        });
      }
    }
  }
  return routes;
}

function classify(guards: unknown[], roles: Role[] | undefined): Access {
  const jwt = guards.includes(JwtAuthGuard);
  if (roles?.length) {
    // @Roles without both guards checks nothing: the worst kind of bug,
    // because the code LOOKS protected.
    return jwt && guards.includes(RolesGuard) && roles.includes(Role.Admin)
      ? 'admin'
      : 'BROKEN';
  }
  if (jwt) return 'user';
  if (guards.includes(OptionalJwtAuthGuard)) return 'guest-or-user';
  return 'public';
}

/** A request with every :param filled in (guards run before the params are read). */
function call(t: TestContext, route: Route) {
  const url = route.path.replace(/:[a-zA-Z]+/g, '000000000000000000000000');
  const http = t.http() as unknown as Record<
    string,
    (url: string) => ReturnType<ReturnType<TestContext['http']>['get']>
  >;
  return http[route.method.toLowerCase()](url);
}

describe('Every route is classified (e2e)', () => {
  let t: TestContext;
  let routes: Route[];
  let shopperToken: string;

  beforeAll(async () => {
    t = await createTestApp();
    await t.resetDb();
    shopperToken = (await registerShopper(t)).token;
    routes = listRoutes(t);
  });
  afterAll(() => t.close());

  it('the list in this file matches the app, route for route', () => {
    expect(routes.length).toBeGreaterThan(70);
    const actual = Object.fromEntries(routes.map((r) => [r.key, r.access]));
    // A new route, a removed route, or a route that changed access: all fail.
    expect(actual).toEqual(EXPECTED);
  });

  it('everything under /admin is admin-only, whatever the list says', () => {
    const notAdmin = routes
      .filter((r) => r.path.startsWith('/admin/') && r.access !== 'admin')
      .map((r) => `${r.key} is ${r.access}`);
    expect(notAdmin).toEqual([]);
  });

  it('no route uses @Roles without the guards that enforce it', () => {
    expect(routes.filter((r) => r.access === 'BROKEN')).toEqual([]);
  });

  it('without a login: every "user" and "admin" route answers 401', async () => {
    const wrong: string[] = [];
    for (const route of routes.filter(
      (r) => r.access === 'user' || r.access === 'admin',
    )) {
      const res = await call(t, route);
      if (res.status !== 401) wrong.push(`${route.key} -> ${res.status}`);
    }
    expect(wrong).toEqual([]);
  });

  it('as a shopper: every "admin" route answers 403 (BFLA)', async () => {
    const wrong: string[] = [];
    for (const route of routes.filter((r) => r.access === 'admin')) {
      const res = await call(t, route).set(bearer(shopperToken));
      if (res.status !== 403) wrong.push(`${route.key} -> ${res.status}`);
    }
    expect(wrong).toEqual([]);
  });

  it('a shopper can not see draft products (Phase 8 decision: catalog reads are admin-only)', async () => {
    const admin = bearer(await t.loginAsAdmin());
    const category = await t.createCategory(admin.Authorization.slice(7));
    const draft = await t
      .http()
      .post('/products')
      .set(admin)
      .send({
        name: 'Unreleased Phone',
        category,
        status: 'draft',
        price: 100,
        stock: 1,
      })
      .expect(201);
    const asShopper = bearer(shopperToken);
    await t.http().get('/products?status=draft').set(asShopper).expect(403);
    await t
      .http()
      .get(`/products/${draft.body.data.id}`)
      .set(asShopper)
      .expect(403);
    // The shop never shows it either.
    const shop = await t.http().get('/store/products').expect(200);
    expect(JSON.stringify(shop.body.data)).not.toContain('Unreleased Phone');
  });

  it('the public routes really are public (no 401 without a login)', async () => {
    const wrong: string[] = [];
    // These want a header or a cookie instead of a login, so this bare call
    // is refused on purpose. Tested in web-login.e2e-spec.ts.
    const webOnly = (key: string) => key.startsWith('POST /auth/web/');
    for (const route of routes.filter(
      (r) =>
        (r.access === 'public' && !webOnly(r.key)) ||
        r.access === 'guest-or-user',
    )) {
      const res = await call(t, route);
      if (res.status === 401 || res.status === 403) {
        wrong.push(`${route.key} -> ${res.status}`);
      }
    }
    expect(wrong).toEqual([]);
  });
});
