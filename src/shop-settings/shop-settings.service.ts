import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model } from 'mongoose';
import { localMobile } from '../addresses/governorates';
import { changesBetween } from '../audit/audit-changes';
import { AuditService } from '../audit/audit.service';
import { CacheService } from '../cache/cache.service';
import { UpdateShopSettingsDto } from './dto/update-shop-settings.dto';
import {
  ReturnShipping,
  SHOP_SETTINGS_ID,
  ShopSettings,
  ShopSettingsDocument,
} from './schemas/shop-settings.schema';

const CACHE_KEY = 'shop-settings';
const CACHE_SECONDS = 600;

export type ShopSettingsView = Omit<ShopSettings, '_id'>;

/** Nothing saved yet. Also the list of what may leave the server. */
const NOTHING: ShopSettingsView = {
  whatsapp: null,
  phone: null,
  email: null,
  hoursAr: null,
  hoursEn: null,
  facebook: null,
  instagram: null,
  tiktok: null,
  announcementAr: null,
  announcementEn: null,
  returnShipping: ReturnShipping.Customer,
  returnRulesAr: null,
  returnRulesEn: null,
  giftWrapPrice: null,
};
const FIELDS = Object.keys(NOTHING) as (keyof ShopSettingsView)[];

@Injectable()
export class ShopSettingsService {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(ShopSettings.name)
    private readonly model: Model<ShopSettingsDocument>,
    private readonly cache: CacheService,
    private readonly audit: AuditService,
  ) {}

  /** For the website: may be a moment old. */
  current(): Promise<ShopSettingsView> {
    return this.cache.getOrBuild(CACHE_KEY, CACHE_SECONDS, () => this.load());
  }

  async load(session: ClientSession | null = null): Promise<ShopSettingsView> {
    const saved = await this.model
      .findById(SHOP_SETTINGS_ID)
      .session(session)
      .lean()
      .exec();
    return Object.fromEntries(
      FIELDS.map((field) => [field, saved?.[field] ?? NOTHING[field]]),
    ) as unknown as ShopSettingsView;
  }

  /** The settings and their audit line: both or neither. */
  async update(dto: UpdateShopSettingsDto): Promise<ShopSettingsView> {
    const set = Object.fromEntries(
      Object.entries(dto).filter(([, value]) => value !== undefined),
    );
    // WhatsApp's links want the country and no plus.
    if (dto.whatsapp) set.whatsapp = `2${localMobile(dto.whatsapp)}`;

    const after = await this.connection.transaction(async (session) => {
      const before = await this.load(session);
      await this.model
        .updateOne(
          { _id: SHOP_SETTINGS_ID },
          { $set: set },
          { upsert: true, session },
        )
        .exec();
      const saved = await this.load(session);
      const changes = changesBetween(before, saved);
      if (Object.keys(changes).length > 0) {
        await this.audit.record(
          {
            action: 'settings.update',
            target: { kind: 'settings', id: SHOP_SETTINGS_ID },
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
