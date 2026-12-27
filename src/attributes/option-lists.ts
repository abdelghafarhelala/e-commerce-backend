import { normalizeSearchText } from '../common/text/search-text';

/**
 * The lists a variant picks from (the website, Step 1). An attribute of a
 * KIND below owns a list of values; any other attribute (Material) is still
 * free text in `variant.options`.
 */
export enum ListKind {
  Size = 'size',
  Color = 'color',
}
export const LIST_KINDS = Object.values(ListKind);

/** The five ages of the home page. Each has a color in docs/design/DESIGN.md. */
export enum AgeGroup {
  Months0To3 = '0-3m',
  Months3To6 = '3-6m',
  Months6To12 = '6-12m',
  Years1To3 = '1-3y',
  Years3To7 = '3-7y',
}

export interface OptionValue {
  /** "6-9m", "blue". What a variant stores: it never changes. */
  key: string;
  name: string;
  nameAr: string;
  /** Small ones first. */
  order: number;
  /** Colors only: "#BFE3F7". */
  hex?: string | null;
  /** Sizes only, like the two below. */
  ageGroup?: AgeGroup | null;
  /** The size chart: which children it fits. null: not known. */
  minHeightCm?: number | null;
  maxHeightCm?: number | null;
}

export interface OptionList {
  /** Where the English name stands in `variant.options`. */
  slug: string;
  values: OptionValue[];
}
/** Missing: this database has no such list (yet). */
export type OptionLists = Partial<Record<ListKind, OptionList>>;

/**
 * Two texts with the same key are the same value: "Blue" and " blue",
 * "أزرق" and "ازرق", "6 – 9 months" and "6-9 months". A dash keeps its place:
 * without it, "1-2y" and "12y" could be mixed up.
 */
export const sameTextKey = (text: string): string =>
  text
    .split(/[-–—]/)
    .map((part) => normalizeSearchText(part.replace(/\./g, 'dot')))
    .join('-');

/** The value whose key or name is this text. undefined: none, so no guess. */
export function findByText(
  values: OptionValue[],
  text: string,
): OptionValue | undefined {
  const wanted = sameTextKey(text);
  return wanted
    ? values.find((value) => textsOf(value).includes(wanted))
    : undefined;
}

/** A value of the list that reads the same as this one (not itself). */
export const findTwin = (values: OptionValue[], value: OptionValue) =>
  values.find(
    (other) =>
      other.key !== value.key &&
      textsOf(other).some((text) => textsOf(value).includes(text)),
  );

const textsOf = ({ key, name, nameAr }: OptionValue) =>
  [key, name, nameAr].map(sameTextKey);

export const byOrder = (a: OptionValue, b: OptionValue) => a.order - b.order;

/** What a shopper needs to show a size. The same for a color, below. */
export function shownSize(lists: OptionLists, key?: string | null) {
  const value = findKey(lists.size, key);
  return (
    value && {
      key: value.key,
      name: value.name,
      nameAr: value.nameAr,
      order: value.order,
      ageGroup: value.ageGroup ?? null,
      minHeightCm: value.minHeightCm ?? null,
      maxHeightCm: value.maxHeightCm ?? null,
    }
  );
}
export type ShownSize = ReturnType<typeof shownSize>;

export function shownColor(lists: OptionLists, key?: string | null) {
  const value = findKey(lists.color, key);
  return (
    value && {
      key: value.key,
      name: value.name,
      nameAr: value.nameAr,
      order: value.order,
      hex: value.hex ?? null,
    }
  );
}
export type ShownColor = ReturnType<typeof shownColor>;

const findKey = (list: OptionList | undefined, key?: string | null) =>
  (key && list?.values.find((value) => value.key === key)) || null;
