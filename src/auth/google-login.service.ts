import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model } from 'mongoose';
import { ApiException } from '../common/errors/api-exception';
import { Role } from '../users/enums/role.enum';
import { NOT_DELETED, User, UserDocument } from '../users/schemas/user.schema';
import { AccessRevocationService } from './access-revocation.service';
import { AuthService, type ClientInfo } from './auth.service';
import type { GoogleLoginDto } from './dto/google-login.dto';
import { type GoogleAccount, GoogleClient } from './google-client';
import { Session, SessionDocument } from './schemas/session.schema';

/**
 * "Continue with Google": log in and sign up are the same button.
 *
 * Whose account is it?
 * 1. Somebody came with this Google account before: theirs.
 * 2. Else, the account with the same email, when Google can speak for that
 *    mailbox. From then on both ways in work.
 * 3. Else, a new account: no password, no phone (the checkout asks for one
 *    with the address), and an email that needs no confirming.
 */
@Injectable()
export class GoogleLoginService {
  constructor(
    private readonly google: GoogleClient,
    private readonly auth: AuthService,
    private readonly revocations: AccessRevocationService,
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    @InjectModel(Session.name)
    private readonly sessions: Model<SessionDocument>,
  ) {}

  /** For the page: show the button? And who are we, for Google? */
  options(): { clientId: string | null } {
    return { clientId: this.google.clientId };
  }

  async login(dto: GoogleLoginDto, client: ClientInfo) {
    const account = await this.google.accountOf(dto);
    let user: UserDocument;
    try {
      user = await this.userOf(account);
    } catch (error) {
      // Two taps at once: the other one just made the account. Look again.
      if ((error as { code?: number }).code !== 11000) throw error;
      user = await this.userOf(account);
    }
    return this.auth.letIn(user, client);
  }

  private async userOf(account: GoogleAccount): Promise<UserDocument> {
    const known = await this.users
      .findOne({ googleId: account.id, ...NOT_DELETED })
      .exec();
    if (known) return allowed(known);

    const sameEmail = await this.users
      .findOne({ email: account.email, ...NOT_DELETED })
      .exec();
    // Another tap made it since the question above: it's this same account.
    if (sameEmail?.googleId === account.id) return allowed(sameEmail);
    if (sameEmail) return this.connect(allowed(sameEmail), account);

    return this.users.create({
      email: account.email,
      name: account.name,
      googleId: account.id,
      emailVerifiedAt: new Date(),
    });
  }

  private async connect(
    user: UserDocument,
    account: GoogleAccount,
  ): Promise<UserDocument> {
    if (!account.ownsMailbox || user.googleId) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        'USE_PASSWORD',
        'This email has an account already. Log in with its password.',
      );
    }
    // Nobody ever proved that the address is theirs. Maybe a stranger signed
    // up with it, and waits with a password for the real owner to come. So
    // the owner gets the account, and the stranger's ways in stop working.
    const wasProven = Boolean(user.emailVerifiedAt);
    const connected = await this.connection.transaction(async (session) => {
      const saved = await this.users
        .findOneAndUpdate(
          { _id: user._id, email: account.email, googleId: null },
          {
            $set: {
              googleId: account.id,
              ...(wasProven ? {} : { emailVerifiedAt: new Date() }),
            },
            ...(wasProven ? {} : { $unset: { password: 1 } }),
          },
          { returnDocument: 'after', session },
        )
        .exec();
      if (saved && !wasProven) {
        await this.sessions
          .updateMany(
            { user: user._id, revokedAt: null },
            { revokedAt: new Date() },
            { session },
          )
          .exec();
      }
      return saved;
    });
    // Another tap was faster: it's connected now.
    if (!connected) return this.userOf(account);
    if (!wasProven) {
      await this.revocations.revokeTokensIssuedBefore(connected.id);
    }
    return connected;
  }
}

/**
 * Not for the team: whoever gets into an admin's Google account must not get
 * the shop with it.
 */
function allowed(user: UserDocument): UserDocument {
  if (user.role !== Role.User) {
    throw new ApiException(
      HttpStatus.FORBIDDEN,
      'STAFF_USE_PASSWORD',
      'Team accounts log in with their password.',
    );
  }
  return user;
}
