import type { AgeGroup, OptionLists } from '../attributes/option-lists';
import { ProductGender, Season } from './enums/audience.enum';

/** The website's own filters. In one filter: OR. Between filters: AND. */
export interface ChoiceFilters {
  size?: string[];
  color?: string[];
  age?: AgeGroup[];
  gender?: ProductGender[];
  season?: Season[];
  inStock?: boolean;
}

/**
 * What a product may say, to be shown to somebody who asks for this. "both"
 * is for a girl too, and "all_year" is for winter too. A product that says
 * nothing (null) is in none of them: we don't guess who it is for.
 */
export const GENDERS_FOR: Record<ProductGender, ProductGender[]> = {
  girl: [ProductGender.Girl, ProductGender.Both],
  boy: [ProductGender.Boy, ProductGender.Both],
  both: [ProductGender.Both],
};
export const SEASONS_FOR: Record<Season, Season[]> = {
  summer: [Season.Summer, Season.AllYear],
  winter: [Season.Winter, Season.AllYear],
  all_year: [Season.AllYear],
};

export const sizesOfAge = (lists: OptionLists, ages: AgeGroup[]) =>
  (lists.size?.values ?? [])
    .filter(({ ageGroup }) => ageGroup && ages.includes(ageGroup))
    .map(({ key }) => key);

/** What ONE variant must be. undefined: this filter is not used. */
export interface WantedChoice {
  sizeKeys?: string[];
  colorKeys?: string[];
  inStock: boolean;
}

/** An age is a group of sizes, so size and age together leave the sizes in both. */
export function wantedChoice(
  { size, age, color, inStock }: ChoiceFilters,
  lists: OptionLists,
): WantedChoice {
  const ofAge = age && sizesOfAge(lists, age);
  return {
    sizeKeys:
      size && ofAge ? size.filter((k) => ofAge.includes(k)) : (size ?? ofAge),
    colorKeys: color,
    inStock: inStock === true,
  };
}

/** The part of a MongoDB filter that these filters add. */
export function choiceMatch(
  filters: ChoiceFilters,
  lists: OptionLists,
): Record<string, unknown> {
  const { gender, season } = filters;
  const { sizeKeys, colorKeys, inStock } = wantedChoice(filters, lists);
  const match: Record<string, unknown> = {};
  if (gender) {
    match.gender = { $in: [...new Set(gender.flatMap((g) => GENDERS_FOR[g]))] };
  }
  if (season) {
    match.season = { $in: [...new Set(season.flatMap((s) => SEASONS_FOR[s]))] };
  }
  if (sizeKeys || colorKeys) {
    // $elemMatch: all of it true of the SAME variant. Without it, a blue one
    // in 2-3 years and a red one in 6-9 months would answer "blue, 6-9 months".
    match.choices = {
      $elemMatch: {
        ...(sizeKeys && { sizeKey: { $in: sizeKeys } }),
        ...(colorKeys && { colorKey: { $in: colorKeys } }),
        ...(inStock && { inStock: true }),
      },
    };
  }
  return match;
}
