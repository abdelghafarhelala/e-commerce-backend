import { HttpStatus } from '@nestjs/common';
import {
  findByText,
  LIST_KINDS,
  ListKind,
  type OptionLists,
} from '../attributes/option-lists';
import { ApiException } from '../common/errors/api-exception';

/** What a variant stores: the picked values, and every option as text. */
interface VariantOptions {
  sizeKey?: string | null;
  colorKey?: string | null;
  options?: Record<string, string>;
}

const FIELD_OF = {
  [ListKind.Size]: 'sizeKey',
  [ListKind.Color]: 'colorKey',
} as const;

/** The error of a key that is in no list: sizeKey or colorKey, and photos. */
export const unknownKey = (kind: ListKind, key: string) =>
  new ApiException(
    HttpStatus.BAD_REQUEST,
    `UNKNOWN_${kind.toUpperCase()}`,
    `"${key}" is not in the list of ${kind}s`,
    { [FIELD_OF[kind]]: key },
  );

/**
 * The website, Step 1 ("expand"): two ways in, one result.
 *
 * - sizeKey / colorKey: must be in the list. `options` gets the English name
 *   too, because the dashboard, the emails and the SKU maker read it.
 * - only text in `options` (today's dashboard): saved as typed. Exactly the
 *   name of a listed value: that one is picked. Anything else: none is.
 *
 * Gives only the fields to save. `now`: the variant as it is, for an update.
 */
export function pickOptions(
  sent: VariantOptions,
  lists: OptionLists,
  now?: VariantOptions,
): VariantOptions {
  const picked: VariantOptions = {};
  const options = { ...(sent.options ?? now?.options) };
  let changed = sent.options !== undefined;

  for (const kind of LIST_KINDS) {
    const field = FIELD_OF[kind];
    const list = lists[kind];
    const key = sent[field];
    if (key) {
      const value = list?.values.find((one) => one.key === key);
      if (!list || !value) throw unknownKey(kind, key);
      picked[field] = key;
      options[list.slug] = value.name;
      changed = true;
    } else if (key === null) {
      picked[field] = null;
      // The text came from the list, so it goes too. A text somebody typed
      // (nothing was picked) stays.
      if (list && !sent.options && now?.[field]) {
        delete options[list.slug];
        changed = true;
      }
    } else if (sent.options) {
      const text = list && options[list.slug];
      picked[field] = (text && findByText(list.values, text)?.key) || null;
    }
  }
  return changed ? { ...picked, options } : picked;
}
