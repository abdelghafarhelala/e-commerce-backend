/**
 * Migration (Phase 9, Step 4): COUNT the dangling references left by the
 * old "really delete" code. It changes nothing, on purpose:
 *
 * - orders whose user no longer exists (removed before Phase 9) or was
 *   deleted: nothing to fix. The order keeps its snapshot, and the admin
 *   order view shows "Deleted user" for both;
 * - products whose category no longer exists: listed, to be fixed BY HAND.
 *   Moving a product into some category automatically would be worse: it
 *   would quietly show up in the wrong place.
 *
 *   npm run migrate                                # with every other pending migration
 *   npm run migrate:count-dangling-references      # only this one, by hand
 */
import type { Migration } from '../migration-runner';

/** Ids that `from.<field>` points to but that don't exist in `to`. */
function danglingPipeline(field: string, to: string, extraMatch: object = {}) {
  return [
    { $match: { [field]: { $ne: null } } },
    {
      $lookup: {
        from: to,
        localField: field,
        foreignField: '_id',
        as: 'target',
        pipeline: [{ $project: { _id: 1, ...extraMatch } }],
      },
    },
  ];
}

export const migration: Migration = {
  id: '2026-12-21-count-dangling-references',
  description:
    'Count orders of missing/deleted users and products of missing categories (changes nothing)',
  async up({ db, log }) {
    const orders = await db
      .collection('orders')
      .aggregate<{ missing: number; deleted: number }>([
        ...danglingPipeline('user', 'users', { deletedAt: 1 }),
        {
          $group: {
            _id: null,
            missing: {
              $sum: { $cond: [{ $eq: [{ $size: '$target' }, 0] }, 1, 0] },
            },
            deleted: {
              $sum: {
                $cond: [
                  {
                    $ne: [
                      { $ifNull: [{ $first: '$target.deletedAt' }, null] },
                      null,
                    ],
                  },
                  1,
                  0,
                ],
              },
            },
          },
        },
      ])
      .toArray();
    log(`orders whose user no longer exists: ${orders[0]?.missing ?? 0}`);
    log(`orders whose user was deleted: ${orders[0]?.deleted ?? 0}`);

    const products = await db
      .collection('products')
      .aggregate<{ _id: unknown; name: string }>([
        ...danglingPipeline('category', 'categories'),
        { $match: { target: { $size: 0 } } },
        { $project: { name: 1 } },
      ])
      .toArray();
    log(`products whose category no longer exists: ${products.length}`);
    for (const p of products.slice(0, 50)) {
      log(`  - ${String(p._id)} ${p.name}: move it to a real category by hand`);
    }
  },
};
