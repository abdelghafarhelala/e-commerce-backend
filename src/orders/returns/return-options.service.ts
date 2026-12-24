import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AttributesService } from '../../attributes/attributes.service';
import { shownColor, shownSize } from '../../attributes/option-lists';
import { ProductStatus } from '../../products/enums/product-status.enum';
import {
  computeEffectivePrice,
  effectiveDiscountFor,
} from '../../products/pricing';
import {
  ProductVariant,
  ProductVariantDocument,
} from '../../products/schemas/product-variant.schema';
import {
  Product,
  ProductDocument,
} from '../../products/schemas/product.schema';
import type { OrderItem } from '../schemas/order.schema';
import type { ReturnPiece } from './return.schema';

type LeanVariant = ProductVariant & { _id: Types.ObjectId };

export interface ExchangeOption extends ReturnPiece {
  /** How many we have now. Never in an answer: competitors read those too. */
  stock: number;
}

/** What one line of an order can be exchanged for. */
@Injectable()
export class ReturnOptionsService {
  constructor(
    @InjectModel(ProductVariant.name)
    private readonly variants: Model<ProductVariantDocument>,
    @InjectModel(Product.name)
    private readonly products: Model<ProductDocument>,
    private readonly attributes: AttributesService,
  ) {}

  /**
   * The other sizes and colors of the same product, in stock, at the same
   * price: no money moves in an exchange. "The same" is by today's prices, so
   * a sale that began or ended since doesn't matter. By variant id of the
   * line. The line's own variant is in the list too: a broken piece can be
   * exchanged for a good one.
   */
  async of(items: OrderItem[]): Promise<Map<string, ExchangeOption[]>> {
    const ids = items.map(({ product }) => product);
    const [products, variants] = await Promise.all([
      this.products
        .find({ _id: { $in: ids }, status: ProductStatus.Published })
        .lean()
        .exec(),
      this.variants
        .find({ product: { $in: ids } })
        .sort({ _id: 1 })
        .lean<LeanVariant[]>()
        .exec(),
    ]);
    const lists = await this.attributes.listsFor(variants);
    const place = (variant: LeanVariant) =>
      shownSize(lists, variant.sizeKey)?.order ?? 0;

    return new Map(
      items.map((item) => {
        const product = products.find((one) => one._id.equals(item.product));
        if (!product) return [String(item.variant), []];
        const priceOf = (variant: LeanVariant) =>
          computeEffectivePrice(
            variant.price,
            effectiveDiscountFor(variant, product),
          );
        const mine = variants.find((one) => one._id.equals(item.variant));
        const price = mine ? priceOf(mine) : item.finalUnitPrice;
        const options = variants
          .filter(
            (one) =>
              one.product.equals(product._id) &&
              one.isActive &&
              one.stock > 0 &&
              priceOf(one) === price,
          )
          .sort((a, b) => place(a) - place(b))
          .map((one) => {
            const size = shownSize(lists, one.sizeKey);
            const color = shownColor(lists, one.colorKey);
            return {
              variant: one._id,
              sku: one.sku,
              options: { ...(one.options as Record<string, string>) },
              size: size && {
                key: size.key,
                name: size.name,
                nameAr: size.nameAr,
              },
              color: color && {
                key: color.key,
                name: color.name,
                nameAr: color.nameAr,
                hex: color.hex,
              },
              stock: one.stock,
            };
          });
        return [String(item.variant), options];
      }),
    );
  }
}
