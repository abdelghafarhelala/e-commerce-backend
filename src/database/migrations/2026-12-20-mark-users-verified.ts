/**
 * Migration (Phase 8, Step 3): email verification is new, so every user who
 * registered BEFORE it is marked verified (at their sign-up date). Without
 * this, nobody could check out after the deploy.
 *
 * Only users WITHOUT the field are touched: new users have
 * `emailVerifiedAt: null` on purpose, and a second run changes nothing.
 *
 *   npm run migrate:mark-users-verified                          # MONGO_URI from .env
 *   MONGO_URI=mongodb://... npm run migrate:mark-users-verified  # another database
 */
import 'dotenv/config';
import mongoose from 'mongoose';
import { markExistingUsersVerified } from '../../users/mark-existing-users-verified';

async function main() {
  const uri = process.env.MONGO_URI;
  if (!uri) {
    throw new Error('MONGO_URI is not set');
  }
  await mongoose.connect(uri);
  const users = mongoose.connection.db!.collection('users');
  const marked = await markExistingUsersVerified(users);
  console.log(`emailVerifiedAt: ${marked} existing users marked verified`);
  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error(error);
  await mongoose.disconnect();
  process.exit(1);
});
