import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types, UpdateQuery } from 'mongoose';
import { assertStrongPassword } from '../auth/password-policy';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { User, UserDocument } from './schemas/user.schema';

@Injectable()
export class UsersService {
  constructor(
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
  ) {}

  /** Register and admin-made users: the password rules apply to both. */
  async create(
    createUserDto: CreateUserDto,
    session?: ClientSession,
  ): Promise<UserDocument> {
    assertStrongPassword(createUserDto.password, createUserDto);
    try {
      const user = new this.userModel(createUserDto);
      return await user.save({ session });
    } catch (error) {
      this.throwIfDuplicateEmail(error);
      throw error;
    }
  }

  async findAll(
    page = 1,
    limit = 10,
  ): Promise<{ data: User[]; page: number; totalPages: number }> {
    const skip = (page - 1) * limit;
    const [data, total] = await Promise.all([
      this.userModel.find().skip(skip).limit(limit).exec(),
      this.userModel.countDocuments().exec(),
    ]);
    return {
      data,
      page,
      totalPages: Math.ceil(total / limit),
    };
  }

  async findOne(id: string): Promise<User> {
    const user = await this.userModel.findById(id).exec();
    if (!user) {
      throw new NotFoundException(`User ${id} not found`);
    }
    return user;
  }

  async update(id: string, updateUserDto: UpdateUserDto): Promise<User> {
    const changes: UpdateQuery<UserDocument> = { ...updateUserDto };
    if (updateUserDto.password !== undefined || updateUserDto.email) {
      const current = await this.findOne(id);
      if (updateUserDto.password !== undefined) {
        // Compared with the name/email the user WILL have after this change.
        assertStrongPassword(updateUserDto.password, {
          email: updateUserDto.email ?? current.email,
          name: updateUserDto.name ?? current.name,
        });
      }
      const newEmail = updateUserDto.email?.trim().toLowerCase();
      if (newEmail && newEmail !== current.email) {
        // A new address hasn't been proven yet (Phase 8, Step 3).
        changes.emailVerifiedAt = null;
      }
    }
    try {
      const user = await this.userModel
        .findByIdAndUpdate(id, changes, {
          new: true,
          runValidators: true,
        })
        .exec();
      if (!user) {
        throw new NotFoundException(`User ${id} not found`);
      }
      return user;
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      this.throwIfDuplicateEmail(error);
      throw error;
    }
  }

  findByEmail(email: string): Promise<UserDocument | null> {
    return this.userModel
      .findOne({ email: email.toLowerCase() })
      .select('+password')
      .exec();
  }

  /** Returns null instead of throwing; optionally inside a transaction. */
  findById(
    id: string | Types.ObjectId,
    session?: ClientSession,
  ): Promise<UserDocument | null> {
    return this.userModel
      .findById(id)
      .session(session ?? null)
      .exec();
  }

  async remove(id: string): Promise<User> {
    const user = await this.userModel.findByIdAndDelete(id).exec();
    if (!user) {
      throw new NotFoundException(`User ${id} not found`);
    }
    return user;
  }

  private throwIfDuplicateEmail(error: unknown): void {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code: number }).code === 11000
    ) {
      throw new ConflictException('Email already exists');
    }
  }
}
