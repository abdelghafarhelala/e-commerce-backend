import type { Collection, Document } from 'mongodb';

/**
 * Users made before email verification existed have NO `emailVerifiedAt`
 * field. They're trusted as they are (nobody is suddenly blocked at
 * checkout): marked verified at the date they registered.
 *
 * New users always have the field (null until they click the link), so
 * they're never touched, and a second run changes nothing.
 * Returns how many users were marked.
 */
export async function markExistingUsersVerified(
  users: Collection<Document>,
): Promise<number> {
  const result = await users.updateMany(
    { emailVerifiedAt: { $exists: false } },
    // A pipeline update: can read the document's own createdAt.
    [{ $set: { emailVerifiedAt: { $ifNull: ['$createdAt', '$$NOW'] } } }],
  );
  return result.modifiedCount;
}
