import {
  ConflictException,
  HttpStatus,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import bcrypt from 'bcrypt';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types, UpdateQuery } from 'mongoose';
import { changesBetween } from '../audit/audit-changes';
import { AuditService } from '../audit/audit.service';
import { ApiException } from '../common/errors/api-exception';
import { AccessRevocationService } from '../auth/access-revocation.service';
import { assertStrongPassword } from '../auth/password-policy';
import { Session, SessionDocument } from '../auth/schemas/session.schema';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateMeDto } from './dto/update-me.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import {
  DELETED_USER_NAME,
  NOT_DELETED,
  User,
  UserDocument,
} from './schemas/user.schema';

/**
 * What else belongs to a user and goes with the account (Phase 9, Step 4).
 * Orders, reviews and audit lines are NOT here: they stay.
 */
const OWNED_COLLECTIONS = [
  'sessions',
  'addresses',
  'children',
  'carts',
  'wishlist_items',
  'one_time_tokens',
];

@Injectable()
export class UsersService {
  constructor(
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    @InjectModel(Session.name)
    private readonly sessionModel: Model<SessionDocument>,
    private readonly revocations: AccessRevocationService,
    @InjectConnection() private readonly connection: Connection,
    private readonly audit: AuditService,
  ) {}

  /** POST /users: an admin creates a user. Logged; sign-up (create) isn't. */
  async createByAdmin(dto: CreateUserDto): Promise<UserDocument> {
    return this.connection.transaction(async (session) => {
      const user = await this.create(dto, session);
      await this.audit.record(
        {
          action: 'user.create',
          target: { kind: 'user', id: user._id },
          changes: { email: user.email, name: user.name, role: user.role },
        },
        session,
      );
      return user;
    });
  }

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
      this.userModel.find(NOT_DELETED).skip(skip).limit(limit).exec(),
      this.userModel.countDocuments(NOT_DELETED).exec(),
    ]);
    return {
      data,
      page,
      totalPages: Math.ceil(total / limit),
    };
  }

  async findOne(id: string): Promise<User> {
    const user = Types.ObjectId.isValid(id)
      ? await this.userModel.findOne({ _id: id, ...NOT_DELETED }).exec()
      : null;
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
      const user = await this.connection.transaction(async (session) => {
        const updated = await this.userModel
          .findByIdAndUpdate(id, changes, {
            returnDocument: 'after',
            runValidators: true,
            session,
          })
          .exec();
        if (!updated) {
          throw new NotFoundException(`User ${id} not found`);
        }
        await this.audit.record(
          {
            action: 'user.update',
            target: { kind: 'user', id: updated._id },
            // The email as saved (lowercase), so "A@x.com" -> "a@x.com"
            // isn't listed as a change.
            changes: changesBetween(current, {
              ...changes,
              ...(newEmail ? { email: newEmail } : {}),
            }),
          },
          session,
        );
        return updated;
      });
      // Redis, not MongoDB: after the commit.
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
      .findByIdAndUpdate(id, changes, {
        returnDocument: 'after',
        runValidators: true,
      })
      .exec();
    if (!user) {
      throw new NotFoundException(`User ${id} not found`);
    }
    return user;
  }

  findByEmail(email: string): Promise<UserDocument | null> {
    return this.userModel
      .findOne({ email: email.toLowerCase(), ...NOT_DELETED })
      .select('+password')
      .exec();
  }

  /** Returns null instead of throwing; optionally inside a transaction. */
  findById(
    id: string | Types.ObjectId,
    session?: ClientSession,
  ): Promise<UserDocument | null> {
    return this.userModel
      .findOne({ _id: id, ...NOT_DELETED })
      .session(session ?? null)
      .exec();
  }

  /**
   * An admin keeps somebody out, or lets them back in. Blocking ends all their
   * sessions; AuthService refuses new ones. Doing it twice changes nothing.
   */
  async setBlocked(id: string, blocked: boolean): Promise<void> {
    await this.findOne(id); // 404 for a deleted account or a nonsense id
    await this.connection.transaction(async (session) => {
      const changed = await this.userModel
        .findOneAndUpdate(
          {
            _id: id,
            ...NOT_DELETED,
            blockedAt: blocked ? null : { $ne: null },
          },
          { blockedAt: blocked ? new Date() : null },
          { session },
        )
        .exec();
      if (!changed) return; // it was like that already
      if (blocked) {
        await this.sessionModel
          .updateMany(
            { user: id, revokedAt: null },
            { revokedAt: new Date() },
            { session },
          )
          .exec();
      }
      await this.audit.record(
        {
          action: blocked ? 'user.block' : 'user.unblock',
          target: { kind: 'user', id },
        },
        session,
      );
    });
    // Redis, not MongoDB: after the commit. Also when nothing changed: the
    // first try may have stopped just before this line.
    if (blocked) await this.revocations.revokeTokensIssuedBefore(id);
  }

  /** DELETE /users/:id (admin). Logged in the audit log. */
  async remove(id: string): Promise<{ id: string; deleted: true }> {
    return this.deleteAccount(id, { byAdmin: true });
  }

  /**
   * DELETE /users/me ("delete my account"; app stores ask for it). The
   * password again: a phone left unlocked must not be enough.
   */
  async removeMe(
    id: string,
    password: string,
  ): Promise<{ id: string; deleted: true }> {
    const user = await this.userModel
      .findOne({ _id: id, ...NOT_DELETED })
      .select('+password')
      .exec();
    if (user && !user.password) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        'NO_PASSWORD',
        'This account has no password yet. Make one with "forgot password".',
      );
    }
    if (!user?.password || !(await bcrypt.compare(password, user.password))) {
      throw new UnauthorizedException('Wrong password');
    }
    return this.deleteAccount(id, { byAdmin: false });
  }

  /**
   * Soft delete + anonymize, in ONE transaction (decision 5):
   * 1. the row stays (orders, reviews, audit lines point to it), but its
   *    personal data is replaced: the old email can sign up again;
   * 2. what only matters to the person goes: sessions, addresses,
   *    children, cart, wishlist, pending email links;
   * 3. their reviews stay, shown as "Deleted user", without the child's
   *    height.
   * Then every token they still hold stops working.
   */
  private async deleteAccount(
    id: string,
    { byAdmin }: { byAdmin: boolean },
  ): Promise<{ id: string; deleted: true }> {
    if (!Types.ObjectId.isValid(id)) {
      throw new NotFoundException(`User ${id} not found`);
    }
    const _id = new Types.ObjectId(id);
    await this.connection.transaction(async (session) => {
      const before = await this.userModel
        .findOneAndUpdate(
          { _id, ...NOT_DELETED },
          {
            $set: {
              deletedAt: new Date(),
              // .invalid is reserved by the internet standards (RFC 2606):
              // it can never receive mail. Unique, because the id is.
              email: `deleted-${id}@deleted.invalid`,
              name: DELETED_USER_NAME,
              phone: null,
              emailVerifiedAt: null,
            },
            $unset: { password: 1, googleId: 1 },
          },
          { returnDocument: 'before', session },
        )
        .exec();
      if (!before) {
        throw new NotFoundException(`User ${id} not found`);
      }
      const db = this.connection.db!;
      // "Tell me when it's back" knows only the address, not the account.
      await db
        .collection('stock_alerts')
        .deleteMany({ email: before.email }, { session });
      for (const name of OWNED_COLLECTIONS) {
        await db.collection(name).deleteMany({ user: _id }, { session });
      }
      await db
        .collection('reviews')
        .updateMany(
          { user: _id },
          { $set: { authorName: DELETED_USER_NAME, heightCm: null } },
          { session },
        );
      if (byAdmin) {
        await this.audit.record(
          {
            action: 'user.delete',
            target: { kind: 'user', id: _id },
            changes: { email: before.email, role: before.role },
          },
          session,
        );
      }
    });
    // Their access tokens are signed and not expired: without this, they'd
    // keep working for up to 15 minutes. (Refresh fails: no sessions left.)
    await this.revocations.revokeTokensIssuedBefore(id);
    return { id, deleted: true };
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
