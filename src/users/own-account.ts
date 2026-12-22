import { HttpStatus } from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy';
import { ApiException } from '../common/errors/api-exception';

/**
 * An admin can't lock themselves out with one wrong click, so a shop never
 * ends up without an admin. Another admin can do it for them. (Deleting your
 * own account is DELETE /users/me: it asks for the password.)
 */
export function assertNotYourself(me: AuthenticatedUser, id: string): void {
  if (me.userId !== id.toLowerCase()) return;
  throw new ApiException(
    HttpStatus.CONFLICT,
    'OWN_ACCOUNT',
    'You can’t block or delete your own account, or take away your own admin role, here',
  );
}
