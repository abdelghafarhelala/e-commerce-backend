import type { PipelineStage } from 'mongoose';
import {
  AgeGroup,
  type OptionLists,
  shownColor,
  shownSize,
} from '../attributes/option-lists';
import { ProductGender, Season } from './enums/audience.enum';
import {
  type ChoiceFilters,
  GENDERS_FOR,
  SEASONS_FOR,
  sizesOfAge,
  wantedChoice,
} from './store-filters';

/** The parts of the filter panel that show numbers. */
export const PANELS = [
  'size',
  'color',
  'age',
  'gender',
  'season',
  'price',
] as const;
export type Panel = (typeof PANELS)[number];

/** The query fields each part sets: its own numbers must ignore them. */
export const OWN_FIELDS: Record<
  Panel,
  (keyof ChoiceFilters | 'minPrice' | 'maxPrice')[]
> = {
  size: ['size'],
  color: ['color'],
  age: ['age'],
  gender: ['gender'],
  season: ['season'],
  price: ['minPrice', 'maxPrice'],
};

/** { "6-9m": 14 }. A key that is missing has no product. */
type Counts = Record<string, number>;

/** What MongoDB counted, before the names are added. This is what we cache. */
export interface RawNumbers {
  total: number;
  counts: Record<Exclude<Panel, 'price'>, Counts>;
  price: { min: number | null; max: number | null };
}

type Stages = PipelineStage.FacetPipelineStage[];
const COUNT = { count: { $sum: 1 } };

/**
 * The sizes (or colors) of each product that somebody with these filters can
 * pick, each once: a product with "6-9 months" in three colors is ONE product.
 * The same conditions on ONE variant as choiceMatch.
 */
function pickable(
  field: 'sizeKey' | 'colorKey',
  filters: ChoiceFilters,
  lists: OptionLists,
): Stages {
  const { sizeKeys, colorKeys, inStock } = wantedChoice(filters, lists);
  const conditions = [
    ...(sizeKeys ? [{ $in: ['$$one.sizeKey', sizeKeys] }] : []),
    ...(colorKeys ? [{ $in: ['$$one.colorKey', colorKeys] }] : []),
    ...(inStock ? ['$$one.inStock'] : []),
  ];
  const matching = {
    $filter: {
      input: { $ifNull: ['$choices', []] },
      as: 'one',
      cond: { $and: conditions },
    },
  };
  return [
    {
      $project: {
        keys: {
          $setUnion: [
            { $map: { input: matching, as: 'one', in: `$$one.${field}` } },
          ],
        },
      },
    },
  ];
}

/** How to count one part, from products that already match its filters. */
export function countStages(
  panel: Panel,
  filters: ChoiceFilters,
  lists: OptionLists,
): Stages {
  switch (panel) {
    case 'size':
    case 'color':
      return [
        ...pickable(`${panel}Key`, filters, lists),
        { $unwind: '$keys' },
        { $group: { _id: '$keys', ...COUNT } },
      ];
    case 'age':
      // One group for each set of sizes. A product with two sizes of one age
      // must count once there, so the ages are added up from the sets.
      return [
        ...pickable('sizeKey', filters, lists),
        { $group: { _id: '$keys', ...COUNT } },
      ];
    case 'gender':
    case 'season':
      return [{ $group: { _id: `$${panel}`, ...COUNT } }];
    case 'price':
      // The "from" price: the one on the card, which the filter compares.
      return [
        {
          $group: {
            _id: null,
            min: { $min: '$minPrice' },
            max: { $max: '$minPrice' },
          },
        },
      ];
  }
}

export type CountRow = {
  _id: string | string[] | null;
  count: number;
  min?: number | null;
  max?: number | null;
};

const sum = (rows: CountRow[]) =>
  rows.reduce((all, { count }) => all + count, 0);

/** The rows of countStages as { key: number }. */
export function toCounts(
  panel: Exclude<Panel, 'price'>,
  rows: CountRow[],
  lists: OptionLists,
): Counts {
  const forEach = (
    keys: string[],
    isIn: (key: string, row: CountRow) => boolean,
  ) =>
    Object.fromEntries(
      keys.map((key) => [key, sum(rows.filter((row) => isIn(key, row)))]),
    );
  switch (panel) {
    case 'size':
    case 'color':
      return Object.fromEntries(
        rows.flatMap(({ _id, count }) =>
          typeof _id === 'string' ? [[_id, count] as const] : [],
        ),
      );
    case 'age':
      return forEach(Object.values(AgeGroup), (age, { _id }) => {
        const sizes = sizesOfAge(lists, [age as AgeGroup]);
        return (_id as string[]).some((size) => sizes.includes(size));
      });
    case 'gender':
      // "both" counts for girl and for boy: she would see it in either.
      return forEach(Object.values(ProductGender), (key, { _id }) =>
        GENDERS_FOR[key as ProductGender].includes(_id as ProductGender),
      );
    case 'season':
      return forEach(Object.values(Season), (key, { _id }) =>
        SEASONS_FOR[key as Season].includes(_id as Season),
      );
  }
}

/** The answer: every choice of the lists, in their order, with its number. */
export function shownNumbers(
  { total, counts, price }: RawNumbers,
  lists: OptionLists,
) {
  const plain = (panel: 'age' | 'gender' | 'season', keys: string[]) =>
    keys.map((key) => ({ key, count: counts[panel][key] ?? 0 }));
  return {
    total,
    sizes: (lists.size?.values ?? []).map(({ key }) => ({
      ...shownSize(lists, key)!,
      count: counts.size[key] ?? 0,
    })),
    colors: (lists.color?.values ?? []).map(({ key }) => ({
      ...shownColor(lists, key)!,
      count: counts.color[key] ?? 0,
    })),
    ages: plain('age', Object.values(AgeGroup)),
    genders: plain('gender', Object.values(ProductGender)),
    seasons: plain('season', Object.values(Season)),
    price,
  };
}
