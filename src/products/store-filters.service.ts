import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AttributesService } from '../attributes/attributes.service';
import type { OptionLists } from '../attributes/option-lists';
import { CacheService } from '../cache/cache.service';
import { CategoriesService } from '../categories/categories.service';
import type { ProductQueryDto } from './dto/product-query.dto';
import { ProductStatus } from './enums/product-status.enum';
import { buildProductMatch } from './product-match';
import { Product, type ProductDocument } from './schemas/product.schema';
import { type ChoiceFilters, choiceMatch } from './store-filters';
import {
  countStages,
  type CountRow,
  OWN_FIELDS,
  type Panel,
  PANELS,
  type RawNumbers,
  shownNumbers,
  toCounts,
} from './store-numbers';

/** What a shopper can ask for: the admin's filters minus status, and more. */
export type StoreQuery = Omit<ProductQueryDto, 'status' | 'page' | 'limit'> &
  ChoiceFilters;

/** The numbers may be this old. The list itself is never cached. */
const NUMBERS_TTL_SECONDS = 60;

const without = (query: StoreQuery, panel: Panel): StoreQuery => ({
  ...query,
  ...Object.fromEntries(OWN_FIELDS[panel].map((field) => [field, undefined])),
});

/**
 * The website, Step 2: which products the store's filters mean, and the
 * number beside each choice.
 */
@Injectable()
export class StoreFiltersService {
  constructor(
    @InjectModel(Product.name)
    private readonly productModel: Model<ProductDocument>,
    private readonly cache: CacheService,
    private readonly attributes: AttributesService,
    private readonly categories: CategoriesService,
  ) {}

  /** Always published products, whatever was asked. */
  async match(query: StoreQuery): Promise<Record<string, unknown>> {
    return this.matchWith(query, await this.listsFor(query));
  }

  /**
   * Every choice with the number of products a shopper would see after picking
   * it. So a part's own numbers ignore what is picked in that part (blue is
   * on: how many has red?), and respect everything else.
   *
   * Only the counts are kept in Redis. The names come from the lists, which
   * have their own note: a renamed color shows at once.
   */
  async numbers(query: StoreQuery) {
    const lists = await this.attributes.shownLists();
    const raw = await this.cache.getOrBuild(
      `store-numbers:${noteOf(query)}`,
      NUMBERS_TTL_SECONDS,
      () => this.countAll(query, lists),
    );
    return shownNumbers(raw, lists);
  }

  private async countAll(
    query: StoreQuery,
    lists: OptionLists,
  ): Promise<RawNumbers> {
    // Parts that are not used have nothing to ignore: they all count the same
    // products, the ones on the list, so one question answers them together.
    // A part in use needs a question of its own.
    const isUsed = (panel: Panel) =>
      OWN_FIELDS[panel].some((field) => query[field] !== undefined);
    const answers = await Promise.all([
      this.count(
        query,
        lists,
        PANELS.filter((panel) => !isUsed(panel)),
        true,
      ),
      ...PANELS.filter(isUsed).map((panel) =>
        this.count(without(query, panel), lists, [panel]),
      ),
    ]);
    const rows = Object.assign({}, ...answers) as Record<
      Panel | 'total',
      CountRow[]
    >;
    const counts = (panel: Exclude<Panel, 'price'>) =>
      toCounts(panel, rows[panel], lists);
    return {
      total: rows.total[0]?.count ?? 0,
      counts: {
        size: counts('size'),
        color: counts('color'),
        age: counts('age'),
        gender: counts('gender'),
        season: counts('season'),
      },
      price: {
        min: rows.price[0]?.min ?? null,
        max: rows.price[0]?.max ?? null,
      },
    };
  }

  /** One question: some parts, over the products that match this query. */
  private async count(
    query: StoreQuery,
    lists: OptionLists,
    panels: Panel[],
    withTotal = false,
  ): Promise<Partial<Record<Panel | 'total', CountRow[]>>> {
    const [answer] = await this.productModel.aggregate<
      Partial<Record<Panel | 'total', CountRow[]>>
    >([
      { $match: await this.matchWith(query, lists) },
      {
        $facet: {
          ...(withTotal && { total: [{ $count: 'count' }] }),
          ...Object.fromEntries(
            panels.map((panel) => [panel, countStages(panel, query, lists)]),
          ),
        },
      },
    ]);
    return answer;
  }

  /** Only an age needs the lists: which sizes are in it. */
  private async listsFor({ age }: StoreQuery): Promise<OptionLists> {
    return age ? this.attributes.shownLists() : {};
  }

  private async matchWith(query: StoreQuery, lists: OptionLists) {
    const match = {
      ...buildProductMatch({ ...query, status: ProductStatus.Published }),
      ...choiceMatch(query, lists),
    };
    if (query.category) {
      // "Girls" also means everything in "Girls > Dresses".
      const ids = await this.categories.withInside(query.category);
      match.category =
        ids.length === 1
          ? new Types.ObjectId(ids[0])
          : { $in: ids.map((id) => new Types.ObjectId(id)) };
    }
    return match;
  }
}

/** The same filters give the same name, in whatever order they were sent. */
function noteOf(query: StoreQuery): string {
  const used = Object.entries(query)
    .filter(([, value]) => value !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return createHash('sha256').update(JSON.stringify(used)).digest('hex');
}
