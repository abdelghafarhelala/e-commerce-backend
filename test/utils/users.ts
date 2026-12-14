import { TestContext } from './test-app';

let counter = 0;

/** Registers a fresh shopper and returns their access token + id. */
export async function registerShopper(
  t: TestContext,
): Promise<{ token: string; userId: string; email: string }> {
  counter += 1;
  const email = `shopper${Date.now()}_${counter}@test.com`;
  const res = await t
    .http()
    .post('/auth/register')
    .send({
      email,
      password: 'User12345',
      name: 'Test Shopper',
      phone: '+201000000001',
      gender: 'male',
    })
    .expect(201);
  return {
    token: res.body.data.accessToken as string,
    userId: res.body.data.user.id as string,
    email,
  };
}

export const bearer = (token: string) => ({
  Authorization: `Bearer ${token}`,
});

export const validAddress = (overrides: Record<string, unknown> = {}) => ({
  fullName: 'Ahmed Ali',
  phone: '01012345678',
  governorate: 'cairo',
  city: 'Nasr City',
  street: '12 Abbas El Akkad St',
  building: '5',
  floor: '3',
  apartment: '7',
  ...overrides,
});
