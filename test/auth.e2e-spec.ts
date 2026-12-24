import { createTestApp, TestContext } from './utils/test-app';

const newUser = (email: string) => ({
  email,
  password: 'User12345',
  name: 'Test User',
  phone: '+201111111111',
  gender: 'male',
});

describe('Auth (e2e)', () => {
  let t: TestContext;

  beforeAll(async () => {
    t = await createTestApp();
  });
  beforeEach(() => t.resetDb());
  afterAll(() => t.close());

  describe('gender is a question nobody has to answer', () => {
    it('signs up without it', async () => {
      const withoutGender: Partial<ReturnType<typeof newUser>> =
        newUser('mona@test.com');
      delete withoutGender.gender;
      const res = await t
        .http()
        .post('/auth/register')
        .send(withoutGender)
        .expect(201);
      expect(res.body.data.user).not.toHaveProperty('gender');
    });

    it('still refuses a word that is not one of the two', async () => {
      await t
        .http()
        .post('/auth/register')
        .send({ ...newUser('mona@test.com'), gender: 'robot' })
        .expect(400);
    });
  });

  describe('bug 1.6: register must never create an admin', () => {
    it('ignores role=admin sent by the client', async () => {
      const res = await t
        .http()
        .post('/auth/register')
        .send({ ...newUser('attacker@test.com'), role: 'admin' })
        .expect(201);

      expect(res.body.data.user.role).toBe('user');
      const saved = await t
        .getModel<{ role: string }>('User')
        .findOne({ email: 'attacker@test.com' });
      expect(saved?.role).toBe('user');
    });
  });
});
