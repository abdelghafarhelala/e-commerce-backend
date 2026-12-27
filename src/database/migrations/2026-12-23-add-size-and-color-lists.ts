/**
 * Migration (the website, Step 1, "expand"): give the "Size" and "Color"
 * attributes their list of values. An attribute that exists keeps its id, its
 * name and its slug; a missing one is made.
 *
 * It adds a list only where there is none: a second run changes nothing, and
 * never brings back a color the shop removed. The heights come with
 * them (Step 11; before that, they were empty). The version that ran before ignores the new fields,
 * so it may still be running.
 *
 *   npm run migrate                              # with every other pending migration
 *   npm run migrate:add-size-and-color-lists     # only this one, by hand
 */
import { LIST_KINDS } from '../../attributes/option-lists';
import { STARTER_LISTS } from '../../attributes/starter-lists';
import type { Migration } from '../migration-runner';

export const migration: Migration = {
  id: '2026-12-23-add-size-and-color-lists',
  description:
    'Give the size and color attributes their lists (website, Step 1)',
  async up({ db, log }) {
    const attributes = db.collection('attributes');
    for (const kind of LIST_KINDS) {
      if (await attributes.findOne({ kind })) {
        log(`${kind}: the list is already there`);
        continue;
      }
      const { name, slug, values } = STARTER_LISTS[kind];
      // The slug first: it is where variants keep their text.
      const existing =
        (await attributes.findOne({ slug })) ??
        (await attributes.findOne({
          name: { $regex: `^${name}$`, $options: 'i' },
        }));
      const now = new Date();
      if (existing) {
        await attributes.updateOne(
          { _id: existing._id },
          { $set: { kind, values, updatedAt: now } },
        );
        log(
          `${kind}: ${values.length} values added to "${String(existing.name)}"`,
        );
      } else {
        await attributes.insertOne({
          name,
          slug,
          kind,
          values,
          createdAt: now,
          updatedAt: now,
          __v: 0,
        });
        log(`${kind}: made "${name}" with ${values.length} values`);
      }
    }
  },
};
