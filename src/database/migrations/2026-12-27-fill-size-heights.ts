/**
 * Migration (the website, Step 11): the size chart. Every starter size that
 * has no height yet gets the one of the European chart (starter-lists.ts).
 *
 * A height the shop typed itself stays, and so does a size of its own ("XL"):
 * we can't know who fits into it. So a second run changes nothing. The website
 * shows the heights after 10 minutes at most: the lists are kept in Redis.
 *
 *   npm run migrate                        # with every other pending migration
 *   npm run migrate:fill-size-heights      # only this one, by hand
 */
import { ListKind, type OptionValue } from '../../attributes/option-lists';
import { STARTER_LISTS } from '../../attributes/starter-lists';
import type { Migration } from '../migration-runner';

export const migration: Migration = {
  id: '2026-12-27-fill-size-heights',
  description:
    'Fill the heights of the sizes that have none (website, Step 11)',
  async up({ db, log }) {
    const attributes = db.collection<{
      kind: ListKind;
      values: OptionValue[];
      updatedAt: Date;
    }>('attributes');
    let filled = 0;
    for (const { key, minHeightCm, maxHeightCm } of STARTER_LISTS.size.values) {
      const { modifiedCount } = await attributes.updateOne(
        {
          kind: ListKind.Size,
          // null matches a missing field too.
          values: { $elemMatch: { key, minHeightCm: null, maxHeightCm: null } },
        },
        {
          $set: {
            'values.$.minHeightCm': minHeightCm,
            'values.$.maxHeightCm': maxHeightCm,
            updatedAt: new Date(),
          },
        },
      );
      filled += modifiedCount;
    }
    log(`${filled} sizes got their height`);
    const list = await attributes.findOne({ kind: ListKind.Size });
    const without = (list?.values ?? []).filter((v) => v.minHeightCm == null);
    if (without.length) {
      log(`Still without: ${without.map(({ name }) => name).join(', ')}`);
    }
  },
};
