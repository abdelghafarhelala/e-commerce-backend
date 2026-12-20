import { createHash } from 'node:crypto';
import { OutboxRelayService } from '../src/outbox/outbox-relay.service';
import { markExistingUsersVerified } from '../src/users/mark-existing-users-verified';
import { drainQueues, fakeEmails } from './utils/jobs';
import { shopHelpers } from './utils/shop';
import { createTestApp, type TestContext } from './utils/test-app';
import {
  bearer,
  registerShopper,
  shopperSignUp,
  validAddress,
} from './utils/users';

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

/** Phase 8, Step 3: you must own the email you register with. */
describe('Email verification (e2e)', () => {
  let t: TestContext;
  const shop = () => shopHelpers(t);

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  beforeEach(async () => {
    await t.resetDb();
    await t.getModel('OneTimeToken').syncIndexes();
    fakeEmails(t.app).reset();
  });

  /** Outbox -> queue -> email, like the worker does in real life. */
  const deliver = async () => {
    await t.app.get(OutboxRelayService).relayPending();
    await drainQueues(t.app);
  };

  /** The token from the newest verification email to `email`. */
  const tokenFromEmail = (email: string) => {
    const mail = fakeEmails(t.app)
      .sent.filter((e) => e.to === email && e.subject === 'Confirm your email')
      .at(-1);
    return mail?.text.match(/verify-email\?token=(\S+)/)?.[1] ?? '';
  };

  /** Sign up through the route, and read the link from the email. */
  async function signUp() {
    const body = shopperSignUp();
    const res = await t.http().post('/auth/register').send(body).expect(201);
    await deliver();
    return {
      email: body.email,
      token: res.body.data.accessToken as string,
      userId: res.body.data.user.id as string,
      user: res.body.data.user as Record<string, unknown>,
      link: tokenFromEmail(body.email),
    };
  }

  const verify = (token: string) =>
    t.http().post('/auth/verify-email').send({ token });
  const resend = (accessToken: string) =>
    t.http().post('/auth/verify-email/resend').set(bearer(accessToken));
  const verifiedAt = async (userId: string) =>
    (await t.getModel<any>('User').findById(userId).lean())
      .emailVerifiedAt as Date | null;

  describe('register', () => {
    it('starts unverified and sends ONE email with a link', async () => {
      const s = await signUp();
      expect(s.user.emailVerifiedAt).toBeNull();
      const mails = fakeEmails(t.app).sent.filter((e) => e.to === s.email);
      expect(mails).toHaveLength(1);
      expect(mails[0].subject).toBe('Confirm your email');
      expect(mails[0].text).toContain(
        'http://localhost:3000/verify-email?token=',
      );
      expect(s.link).toMatch(/^[A-Za-z0-9_-]{43}$/); // 32 random bytes
    });

    it('the database keeps only a hash of the token', async () => {
      const s = await signUp();
      const rows = await t.getModel<any>('OneTimeToken').find().lean();
      expect(rows).toHaveLength(1);
      expect(rows[0].purpose).toBe('email_verification');
      expect(rows[0].tokenHash).toBe(sha256(s.link));
      expect(JSON.stringify(rows)).not.toContain(s.link);
    });

    it('a refused sign-up (used email) leaves no email waiting in the outbox', async () => {
      const s = await signUp();
      fakeEmails(t.app).reset();
      await t
        .http()
        .post('/auth/register')
        .send({ ...shopperSignUp(), email: s.email })
        .expect(409);
      await deliver();
      expect(fakeEmails(t.app).sent).toHaveLength(0);
    });
  });

  describe('POST /auth/verify-email', () => {
    it('the link works once', async () => {
      const s = await signUp();
      const ok = await verify(s.link).expect(200);
      expect(ok.body.data.emailVerifiedAt).toEqual(expect.any(String));
      expect(await verifiedAt(s.userId)).toBeInstanceOf(Date);
      const again = await verify(s.link).expect(400);
      expect(again.body.code).toBe('VERIFY_TOKEN_INVALID');
    });

    it('refuses an expired link, and an unknown one', async () => {
      const s = await signUp();
      await t
        .getModel('OneTimeToken')
        .updateMany({}, { expiresAt: new Date(Date.now() - 1000) });
      expect((await verify(s.link).expect(400)).body.code).toBe(
        'VERIFY_TOKEN_INVALID',
      );
      expect((await verify('x'.repeat(43)).expect(400)).body.code).toBe(
        'VERIFY_TOKEN_INVALID',
      );
      expect(await verifiedAt(s.userId)).toBeNull();
    });

    it('a password-reset token cannot verify an email, and the other way round', async () => {
      const s = await signUp();
      await t
        .http()
        .post('/auth/forgot-password')
        .send({ email: s.email })
        .expect(200);
      await drainQueues(t.app);
      const resetMail = fakeEmails(t.app).sent.find(
        (e) => e.subject === 'Reset your password',
      );
      const resetToken = resetMail?.text.match(/\?token=(\S+)/)?.[1] ?? '';
      expect(resetToken).not.toBe('');

      await verify(resetToken).expect(400);
      const res = await t
        .http()
        .post('/auth/reset-password')
        .send({ token: s.link, newPassword: 'blue horse battery' })
        .expect(400);
      expect(res.body.code).toBe('RESET_TOKEN_INVALID');
      // Both still work for what they were made for.
      await verify(s.link).expect(200);
      await t
        .http()
        .post('/auth/reset-password')
        .send({ token: resetToken, newPassword: 'blue horse battery' })
        .expect(200);
    });
  });

  describe('POST /auth/verify-email/resend', () => {
    it('needs a login', async () => {
      await t.http().post('/auth/verify-email/resend').expect(401);
    });

    it('sends a new link; the old one stops working', async () => {
      const s = await signUp();
      await resend(s.token).expect(200);
      await drainQueues(t.app);
      const second = tokenFromEmail(s.email);
      expect(second).not.toBe(s.link);
      await verify(s.link).expect(400);
      await verify(second).expect(200);
    });

    it('answers 409 EMAIL_ALREADY_VERIFIED once verified', async () => {
      const s = await signUp();
      await verify(s.link).expect(200);
      const res = await resend(s.token).expect(409);
      expect(res.body.code).toBe('EMAIL_ALREADY_VERIFIED');
    });

    it('is limited to 3 per hour per user', async () => {
      const s = await signUp();
      for (let i = 0; i < 3; i++) {
        await resend(s.token).expect(200);
      }
      const res = await resend(s.token).expect(429);
      expect(res.headers['retry-after']).toBeDefined();
    });
  });

  describe('changing the email', () => {
    it('an admin changing it clears the verification, and the old link stops working', async () => {
      const admin = await t.loginAsAdmin();
      const s = await signUp();
      await t
        .http()
        .patch(`/users/${s.userId}`)
        .set(bearer(admin))
        .send({ email: `new-${s.email}` })
        .expect(200);
      expect(await verifiedAt(s.userId)).toBeNull();
      // The link was sent to the OLD address: it must not verify the new one.
      await verify(s.link).expect(400);
    });

    it('a verified user stays verified when the email does not change', async () => {
      const admin = await t.loginAsAdmin();
      const s = await signUp();
      await verify(s.link).expect(200);
      await t
        .http()
        .patch(`/users/${s.userId}`)
        .set(bearer(admin))
        .send({ name: 'New Name', email: s.email.toUpperCase() })
        .expect(200);
      expect(await verifiedAt(s.userId)).toBeInstanceOf(Date);
    });
  });

  describe('what an unverified user can do (decision 2)', () => {
    it('browse, use the cart and log in, but NOT check out (403 EMAIL_NOT_VERIFIED)', async () => {
      const h = shop();
      await h.init();
      const { variantId } = await h.product({ price: 10000 });
      const s = await signUp();

      await t.http().get('/store/products').expect(200);
      await t
        .http()
        .post('/auth/login')
        .send({ email: s.email, password: 'User12345' })
        .expect(200);
      await h.addToCart(s.token, variantId);
      const address = await t
        .http()
        .post('/addresses')
        .set(bearer(s.token))
        .send(validAddress())
        .expect(201);
      const addressId = address.body.data.id as string;

      const refused = await h
        .checkout(s.token, { addressId, expectedTotal: 15000 })
        .expect(403);
      expect(refused.body.code).toBe('EMAIL_NOT_VERIFIED');

      // Verified a moment later: the SAME token (no new login) can check out.
      await verify(s.link).expect(200);
      await h
        .checkout(s.token, { addressId, expectedTotal: 15000 })
        .expect(201);
    });

    it('test helper shoppers are verified (old tests keep checking out)', async () => {
      const s = await registerShopper(t);
      expect(await verifiedAt(s.userId)).toBeInstanceOf(Date);
    });
  });

  describe('migration: existing users are marked verified', () => {
    it('marks users made before this phase, leaves new unverified ones, and a 2nd run changes nothing', async () => {
      const users = t.getModel<any>('User');
      const created = new Date('2026-01-02T03:04:05Z');
      // Old users: no emailVerifiedAt field at all (written directly).
      await users.collection.insertMany([
        { email: 'old1@test.com', name: 'Old', createdAt: created },
        { email: 'old2@test.com', name: 'Old' },
      ]);
      const fresh = await signUp(); // emailVerifiedAt: null on purpose

      const first = await markExistingUsersVerified(users.collection);
      expect(first).toBe(2);
      const old1 = await users.collection.findOne({ email: 'old1@test.com' });
      expect(old1?.emailVerifiedAt).toEqual(created);
      const old2 = await users.collection.findOne({ email: 'old2@test.com' });
      expect(old2?.emailVerifiedAt).toBeInstanceOf(Date);
      expect(await verifiedAt(fresh.userId)).toBeNull();

      expect(await markExistingUsersVerified(users.collection)).toBe(0);
    });
  });
});
