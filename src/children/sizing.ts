import type { OptionValue } from '../attributes/option-lists';
import { monthsBetween, usualHeight } from './growth';

/** One day, and how tall the child was. */
export interface Height {
  /** "2026-12-27" */
  on: string;
  cm: number;
}

/** "Soon too small": within these months. */
const SOON_MONTHS = 2;
/**
 * Without a height we go by the age. Size charts are cut a little larger than
 * the usual child: without this, one of 11 months would get "6-9 months".
 */
const ROOM_CM = 1.3;
/** Small children grow fast: an older height says little about today. */
const measureAgainAfter = (months: number) => (months < 24 ? 3 : 6);

type Size = OptionValue & { minHeightCm: number; maxHeightCm: number };

/** The size chart: the sizes that have a height, small ones first. */
export const chartOf = (sizes: OptionValue[]): Size[] =>
  sizes
    .filter(
      (size): size is Size => size.minHeightCm != null && !!size.maxHeightCm,
    )
    .sort((a, b) => a.maxHeightCm - b.maxHeightCm || a.order - b.order);

export interface FoundSize {
  /** null: taller than the biggest, or there is no size chart. */
  size: Size | null;
  /** The one after it. null: it is the biggest. */
  nextSize: Size | null;
}

/** The smallest one that isn't too short. */
export function sizeForHeight(sizes: OptionValue[], cm: number): FoundSize {
  const chart = chartOf(sizes);
  const at = chart.findIndex(
    ({ maxHeightCm }) => maxHeightCm >= Math.round(cm),
  );
  if (at === -1) return { size: null, nextSize: null };
  return { size: chart[at], nextSize: chart[at + 1] ?? null };
}

export const sizeForAge = (sizes: OptionValue[], months: number) =>
  sizeForHeight(sizes, usualHeight(months) + ROOM_CM);

export interface ChildSize extends FoundSize {
  /** What the size comes from: her measuring, or only the birthday. */
  by: 'height' | 'age';
  /** It will be too small in about two months. */
  isNearNext: boolean;
  /** The last height is old, or there is none. */
  measureAgain: boolean;
}

/**
 * Today's size. A child measured in September is taller in December: what
 * children of this age usually grow is added to the last height.
 */
export function sizeForChild(
  sizes: OptionValue[],
  { birthday, heights }: { birthday: string; heights: Height[] },
  today: string,
): ChildSize {
  const age = monthsBetween(birthday, today);
  const last = heights.at(-1);
  const already = last
    ? last.cm - usualHeight(monthsBetween(birthday, last.on))
    : ROOM_CM;
  const found = sizeForHeight(sizes, usualHeight(age) + already);
  const soon = usualHeight(age + SOON_MONTHS) + already;
  return {
    ...found,
    by: last ? 'height' : 'age',
    isNearNext:
      !!found.size &&
      !!found.nextSize &&
      Math.round(soon) > found.size.maxHeightCm,
    measureAgain:
      !last || monthsBetween(last.on, today) > measureAgainAfter(age),
  };
}
