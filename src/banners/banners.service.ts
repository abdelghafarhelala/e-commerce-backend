import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { changesBetween } from '../audit/audit-changes';
import { AuditService } from '../audit/audit.service';
import { CacheService } from '../cache/cache.service';
import { Category } from '../categories/schemas/category.schema';
import { ApiException } from '../common/errors/api-exception';
import { ImageAttachmentsService } from '../uploads/image-attachments.service';
import {
  BANNERS_CACHE_KEY,
  bannerStates,
  isOn,
  newestStartFirst,
  topNow,
} from './banner-rules';
import { CreateBannerDto } from './dto/create-banner.dto';
import { UpdateBannerDto } from './dto/update-banner.dto';
import { Banner, BannerLink, BannerPlace } from './schemas/banner.schema';

const CACHE_SECONDS = 600;
/** More cards would push the rest of the home page out of sight. */
const MOST_OCCASIONS = 6;

type LeanBanner = Banner & { _id: Types.ObjectId };
/** In the cache: dates are text there. */
type Kept = Omit<LeanBanner, 'startsAt' | 'endsAt' | 'createdAt'> & {
  startsAt: string | null;
  endsAt: string | null;
  createdAt: string;
  linkCategory: string | null;
};

const refuse = (message: string) =>
  new ApiException(HttpStatus.BAD_REQUEST, 'BANNER_RULES', message);

@Injectable()
export class BannersService {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(Banner.name) private readonly banners: Model<Banner>,
    @InjectModel(Category.name) private readonly categories: Model<Category>,
    private readonly attachments: ImageAttachmentsService,
    private readonly cache: CacheService,
    private readonly audit: AuditService,
  ) {}

  /**
   * What the home page shows at this moment. The cache keeps every banner
   * with its dates, not the answer: so one starts and ends on time.
   */
  async forStore(now = new Date()) {
    const kept = await this.cache.getOrBuild<Kept[]>(
      BANNERS_CACHE_KEY,
      CACHE_SECONDS,
      () => this.toKeep(now),
    );
    const all = kept.map((one) => ({
      ...one,
      startsAt: one.startsAt ? new Date(one.startsAt) : null,
      endsAt: one.endsAt ? new Date(one.endsAt) : null,
      createdAt: new Date(one.createdAt),
    }));
    const top = topNow(all, now);
    return {
      top: top ? this.forShopper(top) : null,
      occasions: all
        .filter((one) => one.place === BannerPlace.Occasion && isOn(one, now))
        .sort(newestStartFirst)
        .slice(0, MOST_OCCASIONS)
        .map((one) => this.forShopper(one)),
    };
  }

  /** The newest start first, so what is shown now is near the top. */
  async list() {
    const all = await this.banners.find().lean<LeanBanner[]>().exec();
    all.sort(newestStartFirst);
    const states = bannerStates(all, new Date());
    return all.map((one, i) => ({ ...this.toView(one), state: states[i] }));
  }

  async create(dto: CreateBannerDto) {
    const _id = new Types.ObjectId();
    const set = this.withDates(dto);
    await this.connection.transaction(async (session) => {
      const fields = await this.checked(set as Partial<Banner>, session);
      await this.banners.create(
        [{ ...fields, _id, ...(await this.pictures(_id, fields, session)) }],
        { session },
      );
      await this.audit.record(
        {
          action: 'banner.create',
          target: { kind: 'banner', id: _id },
          changes: { ...set },
        },
        session,
      );
    });
    return this.afterChange(_id);
  }

  async update(id: string, dto: UpdateBannerDto) {
    const _id = this.idOf(id);
    const set = this.withDates(dto);
    await this.connection.transaction(async (session) => {
      const before = await this.findOrThrow(_id, session);
      const fields = await this.checked(
        { ...before, ...set } as Partial<Banner>,
        session,
      );
      const pictures =
        set.imageId !== undefined || set.wideImageId !== undefined
          ? await this.pictures(_id, fields, session, before)
          : {};
      await this.banners
        .updateOne({ _id }, { $set: { ...fields, ...pictures } }, { session })
        .exec();
      const changes = changesBetween(before, set);
      if (Object.keys(changes).length > 0) {
        await this.audit.record(
          {
            action: 'banner.update',
            target: { kind: 'banner', id: _id },
            changes,
          },
          session,
        );
      }
    });
    return this.afterChange(_id);
  }

  async remove(id: string) {
    const _id = this.idOf(id);
    const removed = await this.connection.transaction(async (session) => {
      const before = await this.findOrThrow(_id, session);
      await this.banners.deleteOne({ _id }, { session }).exec();
      await this.attachments.freeAll('banner', [_id], session);
      await this.audit.record(
        {
          action: 'banner.delete',
          target: { kind: 'banner', id: _id },
          changes: { titleAr: before.titleAr, titleEn: before.titleEn },
        },
        session,
      );
      return before;
    });
    await this.cache.invalidate([BANNERS_CACHE_KEY]);
    return this.toView(removed);
  }

  private async afterChange(_id: Types.ObjectId) {
    await this.cache.invalidate([BANNERS_CACHE_KEY]);
    // Its state depends on the others.
    return (await this.list()).find(({ id }) => id === String(_id));
  }

  private withDates<T extends CreateBannerDto | UpdateBannerDto>(dto: T) {
    const date = (text?: string | null) => (text ? new Date(text) : text);
    const sent = Object.entries({
      ...dto,
      startsAt: date(dto.startsAt),
      endsAt: date(dto.endsAt),
    }).filter(([, value]) => value !== undefined);
    return Object.fromEntries(sent) as Partial<Record<keyof Banner, unknown>>;
  }

  /** The rules about more than one field. Forgets what the link lost. */
  private async checked(
    fields: Partial<Banner>,
    session: ClientSession,
  ): Promise<Partial<Banner>> {
    const { place, linkTo, linkCategoryId, linkWords, startsAt, endsAt } =
      fields;
    if (startsAt && endsAt && endsAt <= startsAt) {
      throw refuse('endsAt must be after startsAt');
    }
    if (place === BannerPlace.Top && !fields.wideImageId) {
      throw refuse('The big banner needs a picture for computers');
    }
    if (linkTo === BannerLink.Search && !linkWords) {
      throw refuse('linkWords: the words to search for');
    }
    if (
      linkTo === BannerLink.Category &&
      !(
        linkCategoryId &&
        (await this.categories.exists({ _id: linkCategoryId }).session(session))
      )
    ) {
      throw refuse('linkCategoryId must be a category');
    }
    return {
      ...fields,
      ...(place === BannerPlace.Occasion && { wideImageId: null }),
      linkCategoryId:
        linkTo === BannerLink.Category ? (linkCategoryId ?? null) : null,
      linkWords: linkTo === BannerLink.Search ? (linkWords ?? null) : null,
    };
  }

  /** Claims the pictures, and gives their links. */
  private async pictures(
    _id: Types.ObjectId,
    { imageId, wideImageId }: Partial<Banner>,
    session: ClientSession,
    before?: LeanBanner,
  ) {
    const ids = (one?: Partial<Banner>) =>
      [one?.imageId, one?.wideImageId].filter((id) => id != null);
    const [image, wideImage = null] = await this.attachments.replace(
      'banner',
      _id,
      ids({ imageId, wideImageId }).map(String),
      session,
      ids(before),
    );
    return { image, wideImage };
  }

  private async toKeep(now: Date): Promise<Kept[]> {
    const all = await this.banners
      .find({
        isActive: true,
        $or: [{ endsAt: null }, { endsAt: { $gt: now } }],
      })
      .lean<LeanBanner[]>()
      .exec();
    const categories = await this.categories
      .find({ _id: { $in: all.map((one) => one.linkCategoryId) } }, { slug: 1 })
      .lean()
      .exec();
    const slugs = new Map(categories.map((c) => [String(c._id), c.slug]));
    const kept = all.map((one) => {
      const linkCategory = slugs.get(String(one.linkCategoryId)) ?? null;
      return {
        ...one,
        linkCategory,
        // The category was deleted: better everything than a dead link.
        ...(one.linkTo === BannerLink.Category &&
          !linkCategory && { linkTo: BannerLink.All }),
      };
    });
    // As it comes back from the cache, also the first time.
    return JSON.parse(JSON.stringify(kept)) as Kept[];
  }

  private forShopper(one: Omit<Kept, 'startsAt' | 'endsAt' | 'createdAt'>) {
    return {
      id: String(one._id),
      ...this.words(one),
      linkTo: one.linkTo,
      linkCategory: one.linkCategory,
      linkWords: one.linkWords,
      image: one.image,
      wideImage: one.wideImage,
    };
  }

  private toView(one: LeanBanner) {
    const idOrNull = (id: Types.ObjectId | null) => (id ? String(id) : null);
    return {
      id: String(one._id),
      place: one.place,
      ...this.words(one),
      linkTo: one.linkTo,
      linkCategoryId: idOrNull(one.linkCategoryId),
      linkWords: one.linkWords,
      imageId: String(one.imageId),
      image: one.image,
      wideImageId: idOrNull(one.wideImageId),
      wideImage: one.wideImage,
      startsAt: one.startsAt,
      endsAt: one.endsAt,
      isActive: one.isActive,
    };
  }

  private words(one: Pick<Banner, 'titleAr'> & Partial<Banner>) {
    return {
      titleAr: one.titleAr,
      titleEn: one.titleEn,
      secondAr: one.secondAr ?? null,
      secondEn: one.secondEn ?? null,
      noteAr: one.noteAr ?? null,
      noteEn: one.noteEn ?? null,
      buttonAr: one.buttonAr ?? null,
      buttonEn: one.buttonEn ?? null,
    };
  }

  private idOf(id: string): Types.ObjectId {
    if (!Types.ObjectId.isValid(id)) {
      throw new NotFoundException('Banner not found');
    }
    return new Types.ObjectId(id);
  }

  private async findOrThrow(_id: Types.ObjectId, session: ClientSession) {
    const banner = await this.banners
      .findById(_id)
      .session(session)
      .lean<LeanBanner>()
      .exec();
    if (!banner) throw new NotFoundException('Banner not found');
    return banner;
  }
}
