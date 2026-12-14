import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, isValidObjectId, Model, Types } from 'mongoose';
import { CreateAddressDto, UpdateAddressDto } from './dto/address.dto';
import { Address, AddressDocument } from './schemas/address.schema';

export const MAX_ADDRESSES_PER_USER = 10;

const isDuplicateKey = (error: unknown) =>
  typeof error === 'object' &&
  error !== null &&
  (error as { code?: number }).code === 11000;

/**
 * Every query includes the owner (`user`). Another user's address is a 404,
 * never a 403: we don't confirm that it exists.
 */
@Injectable()
export class AddressesService {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(Address.name)
    private readonly addressModel: Model<AddressDocument>,
  ) {}

  findAll(userId: string) {
    return this.addressModel
      .find({ user: new Types.ObjectId(userId) })
      .sort({ isDefault: -1, createdAt: -1 })
      .exec();
  }

  /** Used by checkout: the address must belong to the user. */
  async findOwned(userId: string, id: string): Promise<AddressDocument> {
    if (!isValidObjectId(id)) {
      throw new NotFoundException('Address not found');
    }
    const address = await this.addressModel
      .findOne({ _id: id, user: new Types.ObjectId(userId) })
      .exec();
    if (!address) {
      throw new NotFoundException('Address not found');
    }
    return address;
  }

  async create(userId: string, dto: CreateAddressDto) {
    const user = new Types.ObjectId(userId);
    const count = await this.addressModel.countDocuments({ user }).exec();
    if (count >= MAX_ADDRESSES_PER_USER) {
      throw new BadRequestException(
        `You can save at most ${MAX_ADDRESSES_PER_USER} addresses`,
      );
    }
    const { isDefault, ...fields } = dto;
    // The first address is the default; otherwise only on request.
    const wantsDefault = count === 0 || isDefault === true;

    const address = await this.addressModel.create({
      ...fields,
      user,
      isDefault: false,
    });
    if (wantsDefault) {
      return this.setDefault(userId, address.id as string);
    }
    return address;
  }

  async update(userId: string, id: string, dto: UpdateAddressDto) {
    const { isDefault, ...fields } = dto;
    await this.findOwned(userId, id);
    const updated = await this.addressModel
      .findOneAndUpdate(
        { _id: id, user: new Types.ObjectId(userId) },
        { $set: fields },
        { new: true, runValidators: true },
      )
      .exec();
    if (!updated) {
      throw new NotFoundException('Address not found');
    }
    return isDefault === true ? this.setDefault(userId, id) : updated;
  }

  async remove(userId: string, id: string) {
    const address = await this.findOwned(userId, id);
    await this.addressModel.deleteOne({ _id: address._id }).exec();
    return { deleted: true, id: address.id as string };
  }

  /**
   * Switch the default: unset the old one + set the new one, in ONE
   * transaction (two writes). The partial unique index is the final guard:
   * if two requests race, one gets E11000 instead of leaving two defaults.
   */
  async setDefault(userId: string, id: string): Promise<AddressDocument> {
    const user = new Types.ObjectId(userId);
    await this.findOwned(userId, id);

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await this.connection.transaction(async (session) => {
          await this.addressModel
            .updateMany(
              { user, isDefault: true, _id: { $ne: id } },
              { $set: { isDefault: false } },
              { session },
            )
            .exec();
          await this.addressModel
            .updateOne(
              { _id: id, user },
              { $set: { isDefault: true } },
              { session },
            )
            .exec();
        });
        break;
      } catch (error) {
        if (!isDuplicateKey(error) || attempt === 2) {
          throw error;
        }
        // Another request switched the default at the same time: try again.
      }
    }
    return this.findOwned(userId, id);
  }
}
