import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { ApiException } from '../../common/errors/api-exception';
import { OutboxService } from '../../outbox/outbox.service';
import { InventoryMovementType } from '../../products/enums/inventory-movement-type.enum';
import { ProductSummaryService } from '../../products/product-summary.service';
import {
  InventoryMovement,
  InventoryMovementDocument,
} from '../../products/schemas/inventory-movement.schema';
import {
  ProductVariant,
  ProductVariantDocument,
} from '../../products/schemas/product-variant.schema';

interface Move {
  variant: Types.ObjectId;
  quantity: number;
  type: InventoryMovementType;
  reason: string;
  returnNumber: string;
  by: string;
  /** For the "low stock" email. */
  name: string;
}

/** Pieces of returns that leave the stock or come back. With their ledger. */
@Injectable()
export class PieceStockService {
  constructor(
    @InjectModel(ProductVariant.name)
    private readonly variants: Model<ProductVariantDocument>,
    @InjectModel(InventoryMovement.name)
    private readonly movements: Model<InventoryMovementDocument>,
    private readonly summaries: ProductSummaryService,
    private readonly outbox: OutboxService,
  ) {}

  /** All of them, or a 409. */
  async take(move: Move, session: ClientSession): Promise<void> {
    const { variant, quantity } = move;
    const after = await this.variants
      .findOneAndUpdate(
        { _id: variant, isActive: true, stock: { $gte: quantity } },
        { $inc: { stock: -quantity } },
        { returnDocument: 'after', session },
      )
      .lean()
      .exec();
    if (!after) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        'OUT_OF_STOCK',
        `Not enough stock for ${move.name}`,
        { variantId: variant.toString() },
      );
    }
    const before = after.stock + quantity;
    await this.note(move, -quantity, before, after, session);
    // Once, when it goes below: the same rule as checkout.
    const { lowStockThreshold: threshold } = after;
    if (before > threshold && after.stock <= threshold) {
      await this.outbox.add(
        'stock.low',
        {
          variantId: variant.toString(),
          sku: after.sku,
          name: move.name,
          stock: after.stock,
          threshold,
        },
        session,
      );
    }
  }

  /** false: this size was deleted since, there is no stock to put it in. */
  async giveBack(move: Move, session: ClientSession): Promise<boolean> {
    const { variant, quantity } = move;
    const after = await this.variants
      .findOneAndUpdate(
        { _id: variant },
        { $inc: { stock: quantity } },
        { returnDocument: 'after', session },
      )
      .lean()
      .exec();
    if (!after) return false;
    await this.note(move, quantity, after.stock - quantity, after, session);
    return true;
  }

  private async note(
    { variant, type, reason, returnNumber, by }: Move,
    quantity: number,
    before: number,
    { stock, product }: ProductVariant,
    session: ClientSession,
  ) {
    await this.summaries.afterStockChange(product, before, stock, session);
    await this.movements.insertMany(
      [
        {
          variant,
          type,
          quantity,
          balanceAfter: stock,
          reason,
          refType: 'return',
          refId: returnNumber,
          createdBy: new Types.ObjectId(by),
        },
      ],
      { session },
    );
  }
}
