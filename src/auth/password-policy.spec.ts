import { HttpException } from '@nestjs/common';
import { assertStrongPassword, passwordProblem } from './password-policy';

/** Phase 8, Step 2: NIST-style rules. Length and "not guessable", no symbol rules. */
describe('password policy', () => {
  const owner = { email: 'Ahmed.Ali@Example.com', name: 'Ahmed Ali' };

  it('accepts a normal password, with no symbol or capital letter needed', () => {
    expect(passwordProblem('blue horse battery', owner)).toBeNull();
    expect(passwordProblem('kitchen-window-42', owner)).toBeNull();
    expect(passwordProblem('User12345', owner)).toBeNull(); // the tests' password
  });

  describe('length', () => {
    it('needs at least 8 characters', () => {
      expect(passwordProblem('Ab1!xyz', owner)).toBe('TOO_SHORT');
      expect(passwordProblem('Ab1!xyzw', owner)).toBeNull();
    });

    it('counts characters for the minimum: 8 Arabic letters are enough', () => {
      expect(passwordProblem('كلمةسرجد', owner)).toBeNull(); // 8 letters, 16 bytes
    });

    it('allows at most 72 BYTES (bcrypt ignores the rest), not 72 characters', () => {
      const bytes72 = 'tea4'.repeat(18);
      expect(passwordProblem(bytes72, owner)).toBeNull();
      expect(passwordProblem(`${bytes72}z`, owner)).toBe('TOO_LONG');
      // Arabic letters take 2 bytes each in UTF-8.
      const arabic36 = 'ب'.repeat(36);
      expect(Buffer.byteLength(arabic36)).toBe(72);
      expect(passwordProblem(arabic36, owner)).not.toBe('TOO_LONG');
      expect(passwordProblem('ب'.repeat(37), owner)).toBe('TOO_LONG');
    });
  });

  describe('not about the owner', () => {
    it('refuses the email, its name part, and the name (any case or spaces)', () => {
      expect(passwordProblem('ahmed.ali@example.com', owner)).toBe(
        'SAME_AS_PERSONAL_INFO',
      );
      expect(passwordProblem('AHMED.ALI', owner)).toBe('SAME_AS_PERSONAL_INFO');
      expect(passwordProblem('  Ahmed Ali  ', owner)).toBe(
        'SAME_AS_PERSONAL_INFO',
      );
      expect(passwordProblem('ahmedali', owner)).toBe('SAME_AS_PERSONAL_INFO');
    });

    it('a password that only CONTAINS the name is fine', () => {
      expect(passwordProblem('ahmed likes green tea', owner)).toBeNull();
    });
  });

  describe('not a common password', () => {
    it('refuses passwords from the list, in any case', () => {
      for (const common of ['password1', 'Qwerty123', '12345678', 'iloveyou']) {
        expect(passwordProblem(common, owner)).toBe('COMMON_PASSWORD');
      }
    });

    it('refuses one character repeated, and simple runs', () => {
      for (const weak of [
        'aaaaaaaaaa',
        '9999999999',
        'abcdefghij',
        '98765432',
      ]) {
        expect(passwordProblem(weak, owner)).toBe('COMMON_PASSWORD');
      }
    });
  });

  it('assertStrongPassword: 400 WEAK_PASSWORD with the reason', () => {
    let error: unknown;
    try {
      assertStrongPassword('password1', owner);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(400);
    expect((error as HttpException).getResponse()).toMatchObject({
      code: 'WEAK_PASSWORD',
      details: { reason: 'COMMON_PASSWORD' },
    });
    expect(() =>
      assertStrongPassword('blue horse battery', owner),
    ).not.toThrow();
  });
});
