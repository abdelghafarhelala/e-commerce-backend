import { BadRequestException, HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model } from 'mongoose';
import { Governorate } from '../addresses/governorates';
import type { Changes } from '../audit/audit-changes';
import { AuditService } from '../audit/audit.service';
import { CacheService } from '../cache/cache.service';
import { ApiException } from '../common/errors/api-exception';
import type { ShippingRules } from '../orders/totals';
import { UpdateDeliveryDto } from './dto/update-delivery.dto';
import { STANDARD_RETURN_DAYS } from './return-days';
import {
  DELIVERY_ID,
  type DeliveryPlace,
  DeliverySettings,
  DeliverySettingsDocument,
} from './schemas/delivery-settings.schema';

const CACHE_KEY = 'delivery';
const CACHE_SECONDS = 600;

export interface Delivery {
  freeFrom: number | null;
  places: ({ governorate: Governorate } & DeliveryPlace)[];
}

/** The rules for one place, or for "somewhere" when we don't know it yet. */
export interface DeliveryRules extends ShippingRules {
  /** The place isn't known, and the price depends on it: this is the lowest. */
  varies: boolean;
}

@Injectable()
export class DeliveryService {
  private readonly standardFee: number;
  private readonly standardFreeFrom: number;

  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(DeliverySettings.name)
    private readonly model: Model<DeliverySettingsDocument>,
    private readonly cache: CacheService,
    private readonly audit: AuditService,
    config: ConfigService,
  ) {
    this.standardFee = Number(config.getOrThrow('SHIPPING_FEE'));
    this.standardFreeFrom = Number(
      config.getOrThrow('FREE_SHIPPING_THRESHOLD'),
    );
  }

  /** For pages: may be a moment old. Money is counted with `load()`. */
  current(): Promise<Delivery> {
    return this.cache.getOrBuild(CACHE_KEY, CACHE_SECONDS, () => this.load());
  }

  /** What the website says: where the owner set no days, the standard ones. */
  async forStore(): Promise<Delivery> {
    const { freeFrom, places } = await this.current();
    return {
      freeFrom,
      places: places.map((place) => ({
        ...place,
        returnDays: place.returnDays ?? STANDARD_RETURN_DAYS,
      })),
    };
  }

  /** Straight from the database, all 27 governorates. */
  async load(session: ClientSession | null = null): Promise<Delivery> {
    const saved = await this.model
      .findById(DELIVERY_ID)
      .session(session)
      .lean()
      .exec();
    return {
      freeFrom: saved ? saved.freeFrom : this.standardFreeFrom,
      places: Object.values(Governorate).map((governorate) => ({
        governorate,
        fee: this.standardFee,
        minDays: null,
        maxDays: null,
        returnDays: null,
        isActive: true,
        // Places saved before `returnDays` don't have it.
        ...saved?.places?.[governorate],
      })),
    };
  }

  /** What the cart and the coupon show. Without a place: the lowest price. */
  async rules(governorate?: Governorate): Promise<DeliveryRules> {
    const { freeFrom, places } = await this.current();
    const known = places.find((place) => place.governorate === governorate);
    if (known) {
      return {
        shippingFee: known.fee,
        freeShippingThreshold: freeFrom,
        varies: false,
      };
    }
    const fees = places.filter((p) => p.isActive).map((p) => p.fee);
    const lowest = fees.length ? Math.min(...fees) : this.standardFee;
    return {
      shippingFee: lowest,
      freeShippingThreshold: freeFrom,
      varies: fees.some((fee) => fee !== lowest),
    };
  }

  /** For checkout: never from the cache. Refuses a place we don't go to. */
  async forOrder(governorate: Governorate): Promise<
    ShippingRules & {
      days: { min: number; max: number } | null;
      returnDays: number;
    }
  > {
    const { freeFrom, places } = await this.load();
    const place = places.find((one) => one.governorate === governorate);
    if (!place?.isActive) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        'NO_DELIVERY_THERE',
        'We do not deliver to this governorate',
        { governorate },
      );
    }
    return {
      shippingFee: place.fee,
      freeShippingThreshold: freeFrom,
      days:
        place.minDays !== null && place.maxDays !== null
          ? { min: place.minDays, max: place.maxDays }
          : null,
      returnDays: place.returnDays ?? STANDARD_RETURN_DAYS,
    };
  }

  /** The prices and their audit line: both or neither. */
  async update(dto: UpdateDeliveryDto): Promise<Delivery> {
    for (const { minDays, maxDays, governorate } of dto.places ?? []) {
      if (
        (minDays === null) !== (maxDays === null) ||
        (minDays ?? 0) > (maxDays ?? 0)
      ) {
        throw new BadRequestException(
          `${governorate}: minDays and maxDays must be both null, or in order`,
        );
      }
    }
    const after = await this.connection.transaction(async (session) => {
      const before = await this.load(session);
      const set: Record<string, unknown> = {
        // The first save: from now on the settings of the server don't count.
        freeFrom: dto.freeFrom === undefined ? before.freeFrom : dto.freeFrom,
      };
      for (const { governorate, ...place } of dto.places ?? []) {
        const old = before.places.find((p) => p.governorate === governorate);
        set[`places.${governorate}`] = {
          ...place,
          returnDays:
            place.returnDays === undefined
              ? (old?.returnDays ?? null)
              : place.returnDays,
        };
      }
      await this.model
        .updateOne(
          { _id: DELIVERY_ID },
          { $set: set },
          { upsert: true, session },
        )
        .exec();
      const saved = await this.load(session);
      const changes = whatChanged(before, saved);
      if (Object.keys(changes).length > 0) {
        await this.audit.record(
          {
            action: 'delivery.update',
            target: { kind: 'delivery', id: DELIVERY_ID },
            changes,
          },
          session,
        );
      }
      return saved;
    });
    await this.cache.invalidate([CACHE_KEY]);
    return after;
  }
}

function whatChanged(before: Delivery, after: Delivery): Changes {
  const changes: Changes = {};
  if (before.freeFrom !== after.freeFrom) {
    changes.freeFrom = { from: before.freeFrom, to: after.freeFrom };
  }
  before.places.forEach((from, i) => {
    const to = after.places[i];
    const isSame = (Object.keys(from) as (keyof typeof from)[]).every(
      (key) => from[key] === to[key],
    );
    if (!isSame)
      changes[from.governorate] = { from: plain(from), to: plain(to) };
  });
  return changes;
}

const plain = ({
  fee,
  minDays,
  maxDays,
  returnDays,
  isActive,
}: DeliveryPlace) => ({
  fee,
  minDays,
  maxDays,
  returnDays,
  isActive,
});
