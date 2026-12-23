import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';
import { AttributesService } from '../attributes/attributes.service';
import type { OptionLists } from '../attributes/option-lists';
import { CategoriesService } from '../categories/categories.service';
import type { ProductQueryDto } from './dto/product-query.dto';
import { ProductStatus } from './enums/product-status.enum';
import { buildProductMatch } from './product-match';
import { type ChoiceFilters, choiceMatch } from './store-filters';

/** What a shopper can ask for: the admin's filters minus status, and more. */
export type StoreQuery = Omit<ProductQueryDto, 'status' | 'page' | 'limit'> &
  ChoiceFilters;

/** The website, Step 2: which products the store's filters mean. */
@Injectable()
export class StoreFiltersService {
  constructor(
    private readonly attributes: AttributesService,
    private readonly categories: CategoriesService,
  ) {}

  /** Always published products, whatever was asked. */
  async match(query: StoreQuery): Promise<Record<string, unknown>> {
    return this.matchWith(query, await this.listsFor(query));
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
