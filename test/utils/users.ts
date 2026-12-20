import { AuthService } from '../../src/auth/auth.service';
import { Gender } from '../../src/users/enums/gender.enum';
import { TestContext } from './test-app';

let counter = 0;

/** A new, unused sign-up body (password "User12345"). */
export function shopperSignUp(): {
  email: string;
  password: string;
  name: string;
  phone: string;
  gender: Gender;
} {
  counter += 1;
  return {
    email: `shopper${Date.now()}_${counter}@test.com`,
    password: 'User12345',
    name: 'Test Shopper',
    phone: '+201000000001',
    gender: Gender.Male,
  };
}

/**
 * Registers a fresh shopper and returns their access token + id.
 * Test SETUP: it calls the same AuthService.register() as POST /auth/register,
 * but not through HTTP, so it never uses up the sign-up rate limit (10 per IP
 * per hour; some tests need 50 shoppers). Tests OF sign-up call the route.
 */
export async function registerShopper(
  t: TestContext,
): Promise<{ token: string; userId: string; email: string }> {
  const body = shopperSignUp();
  const res = await t.app
    .get(AuthService)
    .register(body, { ip: '127.0.0.1', userAgent: 'test-setup' });
  return {
    token: res.accessToken,
    userId: String(res.user._id),
    email: body.email,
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
