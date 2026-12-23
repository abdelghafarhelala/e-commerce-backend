/**
 * Migration (the website, Step 1, "fill"): variants saved with a typed size
 * or color (`options`) get the sizeKey / colorKey of the listed value whose
 * key or name is exactly that text, in either language.
 *
 * A text that is not in the list ("XL") is counted and shown, never guessed:
 * the variant keeps its text and has no key. Then a person decides: add that
 * text to the list (the app gives it to these variants at once), or pick
 * another size for the variant.
 *
 * `options` is not changed. Batches of 1,000 by _id. Only variants without a
 * key are touched, so a second run changes nothing.
 *
 *   npm run migrate                                  # with every other pending migration
 *   npm run migrate:fill-variant-size-and-color      # only this one, by hand
 */
import type { Types } from 'mongoose';
import {
  findByText,
  LIST_KINDS,
  type OptionValue,
} from '../../attributes/option-lists';
import type { Migration } from '../migration-runner';

const BATCH = 1000;
/** More different texts than this: the log says how many are left out. */
const SHOWN = 50;

export const migration: Migration = {
  id: '2026-12-23-fill-variant-size-and-color',
  description:
    'Fill sizeKey/colorKey of variants from their typed text (website, Step 1)',
  async up({ db, log }) {
    const variants = db.collection<{
      _id: Types.ObjectId;
      options?: Record<string, string>;
    }>('product_variants');

    for (const kind of LIST_KINDS) {
      const list = await db
        .collection<{ kind: string; slug: string; values: OptionValue[] }>(
          'attributes',
        )
        .findOne({ kind });
      if (!list) {
        log(`${kind}: no list. Run migrate:add-size-and-color-lists first.`);
        continue;
      }
      const field = `${kind}Key`;
      const text = `options.${list.slug}`;
      const without = { [field]: null, [text]: { $type: 'string' as const } };
      const unknown = new Map<string, number>();
      let filled = 0;
      let lastId: Types.ObjectId | null = null;
      for (;;) {
        const batch = await variants
          .find(lastId ? { ...without, _id: { $gt: lastId } } : without, {
            projection: { [text]: 1 },
          })
          .sort({ _id: 1 })
          .limit(BATCH)
          .toArray();
        if (!batch.length) break;
        lastId = batch[batch.length - 1]._id;

        const writes = batch.flatMap(({ _id, options }) => {
          const typed = options![list.slug];
          const value = findByText(list.values, typed);
          if (!value) {
            unknown.set(typed, (unknown.get(typed) ?? 0) + 1);
            return [];
          }
          return {
            updateOne: {
              // Still the same text and no key: a save in between wins.
              filter: { _id, [field]: null, [text]: typed },
              update: { $set: { [field]: value.key } },
            },
          };
        });
        if (writes.length) {
          const result = await variants.bulkWrite(writes, { ordered: false });
          filled += result.modifiedCount;
        }
      }

      const left = [...unknown.values()].reduce((sum, n) => sum + n, 0);
      log(`${kind}: ${filled} filled, ${left} not in the list (kept as text)`);
      const byCount = [...unknown].sort(([, a], [, b]) => b - a);
      for (const [typed, count] of byCount.slice(0, SHOWN)) {
        log(`  - "${typed}": ${count}`);
      }
      if (byCount.length > SHOWN) {
        log(`  ... and ${byCount.length - SHOWN} more texts`);
      }
    }
  },
};
