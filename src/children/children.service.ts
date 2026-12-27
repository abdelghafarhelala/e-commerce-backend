import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';
import { AttributesService } from '../attributes/attributes.service';
import {
  type OptionLists,
  shownSize,
  type ShownSize,
} from '../attributes/option-lists';
import { ApiException } from '../common/errors/api-exception';
import { CreateChildDto, FindSizeDto, UpdateChildDto } from './dto/child.dto';
import { Child, ChildDocument } from './schemas/child.schema';
import {
  chartOf,
  type ChildSize,
  type FoundSize,
  type Height,
  sizeForAge,
  sizeForChild,
  sizeForHeight,
} from './sizing';

export const MAX_CHILDREN = 10;
/** Every month for five years. Then the oldest goes. */
const MAX_HEIGHTS = 60;
/** We dress them up to 7 years. */
const OLDEST_YEARS = 14;

type WithShownSizes<T extends FoundSize> = Omit<T, 'size' | 'nextSize'> & {
  size: ShownSize;
  nextSize: ShownSize;
};
export type ShownChild = {
  id: string;
  name: string;
  birthday: string;
  heights: Height[];
} & WithShownSizes<ChildSize>;

/**
 * Every query names the owner, like the addresses: somebody else's child is a
 * 404, never a 403.
 */
@Injectable()
export class ChildrenService {
  private readonly timezone: string;

  constructor(
    @InjectModel(Child.name) private readonly childModel: Model<ChildDocument>,
    private readonly attributes: AttributesService,
    config: ConfigService,
  ) {
    this.timezone = config.getOrThrow('REPORT_TIMEZONE');
  }

  async findAll(userId: string): Promise<ShownChild[]> {
    const [children, lists] = await Promise.all([
      this.childModel
        .find({ user: new Types.ObjectId(userId) })
        .sort({ createdAt: 1 })
        .exec(),
      this.attributes.shownLists(),
    ]);
    return children.map((child) => this.shown(child, lists));
  }

  async create(
    userId: string,
    { heightCm, ...fields }: CreateChildDto,
  ): Promise<ShownChild> {
    this.checkBirthday(fields.birthday);
    const user = new Types.ObjectId(userId);
    if ((await this.childModel.countDocuments({ user })) >= MAX_CHILDREN) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        'TOO_MANY_CHILDREN',
        `You can save at most ${MAX_CHILDREN} children`,
        { max: MAX_CHILDREN },
      );
    }
    const child = await this.childModel.create({
      ...fields,
      user,
      heights: heightCm ? [{ on: this.today(), cm: heightCm }] : [],
    });
    return this.shown(child, await this.attributes.shownLists());
  }

  update(userId: string, id: string, dto: UpdateChildDto) {
    if (dto.birthday !== undefined) this.checkBirthday(dto.birthday);
    return this.change(userId, id, [
      // $literal: a name like "$user" is a name, not a field.
      ...Object.entries(dto)
        .filter(([, value]) => value !== undefined)
        .map(([field, value]) => ({
          $set: { [field]: { $literal: value as string } },
        })),
      // A birthday that moved later: no height from before it.
      { $set: { heights: heightsWhere({ $gte: ['$$one.on', '$birthday'] }) } },
    ]);
  }

  /** Today's height. A second one today takes the place of the first. */
  addHeight(userId: string, id: string, cm: number) {
    const on = this.today();
    return this.change(userId, id, [
      {
        $set: {
          heights: {
            $slice: [
              {
                $concatArrays: [
                  heightsWhere({ $ne: ['$$one.on', on] }),
                  [{ on, cm }],
                ],
              },
              -MAX_HEIGHTS,
            ],
          },
        },
      },
    ]);
  }

  /** She typed a wrong one. */
  removeHeight(userId: string, id: string, on: string) {
    return this.change(userId, id, [
      {
        $set: {
          heights: heightsWhere({ $ne: ['$$one.on', { $literal: on }] }),
        },
      },
    ]);
  }

  async remove(userId: string, id: string) {
    const { deletedCount } = await this.childModel.deleteOne(
      this.owned(userId, id),
    );
    if (!deletedCount) throw notFound();
    return { deleted: true, id };
  }

  // =============================================== for everybody, no account

  /** The size chart: the sizes that have a height. */
  async chart(): Promise<ShownSize[]> {
    const lists = await this.attributes.shownLists();
    return chartOf(lists.size?.values ?? []).map(({ key }) =>
      shownSize(lists, key),
    );
  }

  async findSize({ cm, months }: FindSizeDto) {
    if (cm === undefined && months === undefined) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        'HEIGHT_OR_AGE_NEEDED',
        'Send cm or months',
      );
    }
    const lists = await this.attributes.shownLists();
    const sizes = lists.size?.values ?? [];
    return withShownSizes(
      cm === undefined ? sizeForAge(sizes, months!) : sizeForHeight(sizes, cm),
      lists,
    );
  }

  // ---------------------------------------------------------------- helpers

  /** One question to the database, so two phones at once lose nothing. */
  private async change(
    userId: string,
    id: string,
    steps: { $set: Record<string, unknown> }[],
  ): Promise<ShownChild> {
    const child = await this.childModel
      .findOneAndUpdate(this.owned(userId, id), steps, {
        returnDocument: 'after',
        updatePipeline: true,
      })
      .exec();
    if (!child) throw notFound();
    return this.shown(child, await this.attributes.shownLists());
  }

  private owned(userId: string, id: string) {
    if (!isValidObjectId(id)) throw notFound();
    return { _id: new Types.ObjectId(id), user: new Types.ObjectId(userId) };
  }

  private shown(child: ChildDocument, lists: OptionLists): ShownChild {
    const { name, birthday } = child;
    const heights = child.heights.map(({ on, cm }) => ({ on, cm }));
    const size = sizeForChild(
      lists.size?.values ?? [],
      { birthday, heights },
      this.today(),
    );
    return {
      id: child.id,
      name,
      birthday,
      heights,
      ...withShownSizes(size, lists),
    };
  }

  /** In Egypt: at one in the morning there, UTC still says yesterday. */
  private today(): string {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: this.timezone,
    }).format(new Date());
  }

  private checkBirthday(birthday: string): void {
    const day = new Date(`${birthday}T00:00:00Z`);
    // 31 February becomes a day in March: not what was sent.
    const isReal =
      !Number.isNaN(day.getTime()) &&
      day.toISOString().slice(0, 10) === birthday;
    const today = this.today();
    const oldest = `${Number(today.slice(0, 4)) - OLDEST_YEARS}${today.slice(4)}`;
    if (!isReal || birthday > today || birthday < oldest) {
      throw new ApiException(
        HttpStatus.BAD_REQUEST,
        'BAD_BIRTHDAY',
        `The birthday must be a day in the last ${OLDEST_YEARS} years`,
      );
    }
  }
}

const notFound = () => new NotFoundException('Child not found');

const heightsWhere = (cond: object) => ({
  $filter: { input: '$heights', as: 'one', cond },
});

const withShownSizes = <T extends FoundSize>(
  { size, nextSize, ...rest }: T,
  lists: OptionLists,
) => ({
  ...rest,
  size: shownSize(lists, size?.key),
  nextSize: shownSize(lists, nextSize?.key),
});
