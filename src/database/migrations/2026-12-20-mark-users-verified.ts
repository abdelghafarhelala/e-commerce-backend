/**
 * Migration (Phase 8, Step 3): email verification is new, so every user who
 * registered BEFORE it is marked verified (at their sign-up date). Without
 * this, nobody could check out after the deploy.
 *
 * Only users WITHOUT the field are touched: new users have
 * `emailVerifiedAt: null` on purpose, and a second run changes nothing.
 *
 *   npm run migrate                        # with every other pending migration
 *   npm run migrate:mark-users-verified    # only this one, by hand
 */
import type { Migration } from '../migration-runner';
import { markExistingUsersVerified } from '../../users/mark-existing-users-verified';

export const migration: Migration = {
  id: '2026-12-20-mark-users-verified',
  description:
    'Mark users made before email verification as verified (Phase 8)',
  async up({ db, log }) {
    const marked = await markExistingUsersVerified(db.collection('users'));
    log(`${marked} existing users marked verified`);
  },
};
