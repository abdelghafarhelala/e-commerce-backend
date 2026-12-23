import { Types } from 'mongoose';
import {
  computeProductSummary,
  type SummaryVariant,
} from '../../src/products/product-summary';
import { useStarterLists } from './lists';
import type { TestContext } from './test-app';

/** "6-9m blue": in stock. "6-9m blue 0": sold out. "off": switched off. */
type Variant = `${string} ${string}` | `${string} ${string} ${'0' | 'off'}`;

export interface FilterProduct {
  name: string;
  variants: Variant[];
  category?: Types.ObjectId;
  gender?: string | null;
  season?: string | null;
  price?: number;
  onSale?: boolean;
  status?: string;
}

/**
 * Products written straight to the database: the filters read the product
 * only, and hundreds of them take a moment. How the app fills `choices` is
 * tested in product-choices.e2e-spec.ts.
 */
export function filterShop(t: TestContext) {
  const categories = () => t.getModel<Record<string, unknown>>('Category');
  return {
    lists: () => useStarterLists(t),

    async category(name: string, parent?: Types.ObjectId) {
      const made = await categories().create({
        name,
        slug: name.toLowerCase(),
        parent: parent ?? null,
      });
      return made._id as Types.ObjectId;
    },

    async add(...products: FilterProduct[]) {
      const start = Date.now();
      await t.getModel<Record<string, unknown>>('Product').insertMany(
        products.map(({ variants, price = 10000, onSale, ...rest }, i) => {
          const sizes: SummaryVariant[] = variants.map((text) => {
            const [sizeKey, colorKey, state] = text.split(' ');
            return {
              sizeKey: sizeKey === '-' ? null : sizeKey,
              colorKey: colorKey === '-' ? null : colorKey,
              stock: state === '0' ? 0 : 3,
              isActive: state !== 'off',
              price,
            };
          });
          return {
            category: new Types.ObjectId(),
            status: 'published',
            ...rest,
            slug: `p-${new Types.ObjectId().toString()}`,
            searchText: rest.name.toLowerCase(),
            ...computeProductSummary({}, sizes),
            hasDiscount: onSale ?? false,
            // The first one is the newest: lists come back in this order.
            createdAt: new Date(start - i * 1000),
          };
        }),
      );
    },

    /** The names on the list, for a query string. */
    async names(query: string): Promise<string[]> {
      const res = await t
        .http()
        .get(`/store/products?limit=100&${query}`)
        .expect(200);
      return (res.body.data as { name: string }[]).map((p) => p.name);
    },
  };
}
