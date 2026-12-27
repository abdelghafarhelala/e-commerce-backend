import type { Migration } from '../migration-runner';
import { migration as stringRefs } from './2026-11-29-string-refs-to-objectid';
import { migration as dropUnusedIndexes } from './2026-12-15-drop-unused-indexes';
import { migration as productSearchText } from './2026-12-15-product-search-text';
import { migration as productSummary } from './2026-12-15-product-summary';
import { migration as productBrandKey } from './2026-12-16-product-brand-key';
import { migration as markUsersVerified } from './2026-12-20-mark-users-verified';
import { migration as countDanglingReferences } from './2026-12-21-count-dangling-references';
import { migration as fillDiscountObject } from './2026-12-21-fill-discount-object';
import { migration as dropOldDiscountFields } from './2026-12-22-drop-old-discount-fields';
import { migration as addSizeAndColorLists } from './2026-12-23-add-size-and-color-lists';
import { migration as fillVariantSizeAndColor } from './2026-12-23-fill-variant-size-and-color';
import { migration as productChoices } from './2026-12-23-product-choices';
import { migration as fillSizeHeights } from './2026-12-27-fill-size-heights';

/**
 * Every migration, in the order they run (by id; the runner sorts them too).
 * Adding one: a new file `YYYY-MM-DD-<name>.ts` exporting `migration`, one
 * line here, a `migrate:<name>` script in package.json, a row in CLAUDE.md.
 */
export const MIGRATIONS: Migration[] = [
  stringRefs,
  dropUnusedIndexes,
  productSearchText,
  productSummary,
  productBrandKey,
  markUsersVerified,
  countDanglingReferences,
  fillDiscountObject,
  dropOldDiscountFields,
  addSizeAndColorLists,
  fillVariantSizeAndColor,
  productChoices,
  fillSizeHeights,
];
