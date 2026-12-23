import { AgeGroup, ListKind, type OptionValue } from './option-lists';

type Names = [key: string, name: string, nameAr: string];

const SIZES: [...Names, ageGroup: AgeGroup][] = [
  ['0-3m', '0-3 months', '0-3 شهور', AgeGroup.Months0To3],
  ['3-6m', '3-6 months', '3-6 شهور', AgeGroup.Months3To6],
  ['6-9m', '6-9 months', '6-9 شهور', AgeGroup.Months6To12],
  ['9-12m', '9-12 months', '9-12 شهر', AgeGroup.Months6To12],
  ['12-18m', '12-18 months', '12-18 شهر', AgeGroup.Years1To3],
  ['18-24m', '18-24 months', '18-24 شهر', AgeGroup.Years1To3],
  ['2-3y', '2-3 years', '2-3 سنين', AgeGroup.Years1To3],
  ['3-4y', '3-4 years', '3-4 سنين', AgeGroup.Years3To7],
  ['4-5y', '4-5 years', '4-5 سنين', AgeGroup.Years3To7],
  ['5-6y', '5-6 years', '5-6 سنين', AgeGroup.Years3To7],
  ['6-7y', '6-7 years', '6-7 سنين', AgeGroup.Years3To7],
];

const COLORS: [...Names, hex: string][] = [
  ['white', 'White', 'أبيض', '#FFFFFF'],
  ['cream', 'Cream', 'سكري', '#FFF1C9'],
  ['beige', 'Beige', 'بيج', '#E3D0B4'],
  ['honey', 'Honey', 'عسلي', '#C68A4B'],
  ['brown', 'Brown', 'بني', '#7A4E2D'],
  ['yellow', 'Yellow', 'أصفر', '#FFC94A'],
  ['orange', 'Orange', 'برتقالي', '#FF8A65'],
  ['peach', 'Peach', 'خوخي', '#FFD3C0'],
  ['pink', 'Pink', 'بمبي', '#F7B6CC'],
  ['red', 'Red', 'أحمر', '#C93B4A'],
  ['purple', 'Purple', 'موف', '#B9A3E3'],
  ['light-blue', 'Light Blue', 'لبني', '#BFE3F7'],
  ['blue', 'Blue', 'أزرق', '#2F6FB7'],
  ['navy', 'Navy', 'كحلي', '#1F2A4D'],
  ['mint', 'Mint', 'نعناعي', '#BFE8D4'],
  ['green', 'Green', 'أخضر', '#4B8B5A'],
  ['grey', 'Grey', 'رمادي', '#9A9AA2'],
  ['black', 'Black', 'أسود', '#1E1B26'],
];

interface StarterList {
  name: string;
  slug: string;
  kind: ListKind;
  values: OptionValue[];
}

/**
 * What a shop starts with: a migration adds them once, and from then on the
 * shop's own list is the truth. The centimeters are missing on purpose: they
 * come from the supplier's size chart, and a wrong one means a returned order.
 */
export const STARTER_LISTS: Record<ListKind, StarterList> = {
  size: {
    name: 'Size',
    slug: 'size',
    kind: ListKind.Size,
    values: SIZES.map(([key, name, nameAr, ageGroup], i) => ({
      key,
      name,
      nameAr,
      order: i + 1,
      ageGroup,
    })),
  },
  color: {
    name: 'Color',
    slug: 'color',
    kind: ListKind.Color,
    values: COLORS.map(([key, name, nameAr, hex], i) => ({
      key,
      name,
      nameAr,
      order: i + 1,
      hex,
    })),
  },
};
