import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types, UpdateQuery } from 'mongoose';
import { AccessRevocationService } from '../auth/access-revocation.service';
import { assertStrongPassword } from '../auth/password-policy';
import { Session, SessionDocument } from '../auth/schemas/session.schema';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateMeDto } from './dto/update-me.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { User, UserDocument } from './schemas/user.schema';

@Injectable()
export class UsersService {
  constructor(
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    @InjectModel(Session.name)
    private readonly sessionModel: Model<SessionDocument>,
    private readonly revocations: AccessRevocationService,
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
    // Read first: the rules below compare the old and the new values.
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
      await this.takeAccessBackIfNeeded(current, updateUserDto);
      return user;
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      this.throwIfDuplicateEmail(error);
      throw error;
    }
  }

  /**
   * Phase 8, Step 4. A new role: tokens already out carry the OLD role, so
   * they stop working; the app refreshes and gets the new one. A new
   * password: whoever knew the old one is logged out everywhere (sessions
   * too, like a reset), else they'd simply refresh.
   */
  private async takeAccessBackIfNeeded(
    before: User,
    dto: UpdateUserDto,
  ): Promise<void> {
    const id = String((before as UserDocument)._id);
    const roleChanged = dto.role !== undefined && dto.role !== before.role;
    const passwordChanged = dto.password !== undefined;
    if (passwordChanged) {
      await this.sessionModel
        .updateMany({ user: id, revokedAt: null }, { revokedAt: new Date() })
        .exec();
    }
    if (roleChanged || passwordChanged) {
      await this.revocations.revokeTokensIssuedBefore(id);
    }
  }

  /**
   * PATCH /users/me. Takes ONLY the three profile fields, even if a caller
   * passes a bigger object: a second wall behind the DTO.
   */
  async updateProfile(id: string, dto: UpdateMeDto): Promise<User> {
    const changes = Object.fromEntries(
      (['name', 'phone', 'gender'] as const)
        .filter((field) => dto[field] !== undefined)
        .map((field) => [field, dto[field]]),
    );
    const user = await this.userModel
      .findByIdAndUpdate(id, changes, { new: true, runValidators: true })
      .exec();
    if (!user) {
      throw new NotFoundException(`User ${id} not found`);
    }
    return user;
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
    // Their tokens are signed and not expired: without this, they'd keep
    // working for up to 15 minutes. (Refresh already fails: no user.)
    await this.revocations.revokeTokensIssuedBefore(id);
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
