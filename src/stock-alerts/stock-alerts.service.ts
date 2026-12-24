import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AttributesService } from '../attributes/attributes.service';
import { shownColor, shownSize } from '../attributes/option-lists';
import { ApiException } from '../common/errors/api-exception';
import { EmailsService } from '../emails/emails.service';
import { ProductStatus } from '../products/enums/product-status.enum';
import {
  ProductVariant,
  ProductVariantDocument,
} from '../products/schemas/product-variant.schema';
import { Product, ProductDocument } from '../products/schemas/product.schema';
import { StockAlert, StockAlertDocument } from './stock-alert.schema';

/** Nobody can make us write to a stranger about everything in the shop. */
export const MAX_ALERTS_PER_EMAIL = 20;
/** Emails in one run. The next run, minutes later, takes the others. */
const PER_RUN = 500;

type Lean<T> = T & { _id: Types.ObjectId };

@Injectable()
export class StockAlertsService {
  constructor(
    @InjectModel(StockAlert.name)
    private readonly alerts: Model<StockAlertDocument>,
    @InjectModel(ProductVariant.name)
    private readonly variants: Model<ProductVariantDocument>,
    @InjectModel(Product.name)
    private readonly products: Model<ProductDocument>,
    private readonly attributes: AttributesService,
    private readonly emails: EmailsService,
    private readonly config: ConfigService,
  ) {}

  async add(variantId: string, email: string): Promise<{ waiting: true }> {
    const variant = await this.variants
      .findOne({ _id: variantId, isActive: true }, { product: 1, stock: 1 })
      .lean<Lean<ProductVariant>>()
      .exec();
    const isInShop =
      variant &&
      (await this.products.exists({
        _id: variant.product,
        status: ProductStatus.Published,
      }));
    if (!isInShop) {
      throw new NotFoundException('Product not found');
    }
    if (variant.stock > 0) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        'IN_STOCK',
        'It is in stock now',
      );
    }
    const one = { variant: variant._id, email };
    if (
      !(await this.alerts.exists(one)) &&
      (await this.alerts.countDocuments({ email })) >= MAX_ALERTS_PER_EMAIL
    ) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        'TOO_MANY_ALERTS',
        `One address can wait for ${MAX_ALERTS_PER_EMAIL} things`,
        { max: MAX_ALERTS_PER_EMAIL },
      );
    }
    try {
      await this.alerts.updateOne(
        one,
        { $setOnInsert: { product: variant.product } },
        { upsert: true },
      );
    } catch (error) {
      // A double tap: the other one was faster.
      if ((error as { code?: number }).code !== 11000) throw error;
    }
    return { waiting: true };
  }

  /** For the dashboard: how many wait for each size and color. */
  waitingFor(productId: string): Promise<{ variant: string; count: number }[]> {
    return this.alerts
      .aggregate<{ variant: string; count: number }>([
        { $match: { product: new Types.ObjectId(productId) } },
        { $group: { _id: '$variant', count: { $sum: 1 } } },
        { $sort: { count: -1, _id: 1 } },
        { $project: { _id: 0, variant: { $toString: '$_id' }, count: 1 } },
      ])
      .exec();
  }

  /**
   * Every few minutes: what is back, and who waited for it?
   *
   * It looks at the stock itself. Stock comes back in many ways (a restock, a
   * cancelled order, a return, a card that wasn't paid), and this way none of
   * them has to remember to tell us.
   *
   * The email first, then the row is deleted: a crash in between asks for the
   * same email again, and its key makes that one email.
   */
  async sendDue(): Promise<{ sent: number } | null> {
    const page = this.config.get<string>('PAYMENT_RETURN_URL');
    if (!page) return null; // we don't know the website's address
    const waitedFor = await this.alerts.distinct('variant').exec();
    if (waitedFor.length === 0) return null;
    const back = await this.variants
      .find({ _id: { $in: waitedFor }, isActive: true, stock: { $gt: 0 } })
      .lean<Lean<ProductVariant>[]>()
      .exec();
    const products = await this.products
      .find(
        {
          _id: { $in: back.map(({ product }) => product) },
          status: ProductStatus.Published,
        },
        { name: 1, nameAr: 1, slug: 1 },
      )
      .lean<Lean<Product>[]>()
      .exec();
    const productOf = new Map(products.map((one) => [String(one._id), one]));
    const things = new Map(
      back.flatMap((variant) => {
        const product = productOf.get(String(variant.product));
        return product
          ? [[String(variant._id), { variant, product }] as const]
          : [];
      }),
    );
    if (things.size === 0) return null;

    const lists = await this.attributes.listsFor(back);
    const due = await this.alerts
      .find({
        variant: { $in: [...things.values()].map((one) => one.variant._id) },
      })
      .sort({ createdAt: 1 }) // who waited longest hears it first
      .limit(PER_RUN)
      .lean<Lean<StockAlert>[]>()
      .exec();
    for (const alert of due) {
      const thing = things.get(String(alert.variant));
      if (!thing) continue;
      const { variant, product } = thing;
      const picked = [
        shownSize(lists, variant.sizeKey),
        shownColor(lists, variant.colorKey),
      ].flatMap((value) => (value ? (value.nameAr ?? value.name) : []));
      await this.emails.enqueue({
        key: `back-in-stock:${String(alert._id)}`,
        to: alert.email,
        template: 'back-in-stock',
        params: {
          item: product.nameAr ?? product.name,
          picked: picked.join('، '),
          url: new URL(`/product/${product.slug}`, page).href,
        },
      });
      await this.alerts.deleteOne({ _id: alert._id });
    }
    return { sent: due.length };
  }
}
