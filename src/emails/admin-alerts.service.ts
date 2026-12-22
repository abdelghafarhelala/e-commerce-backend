import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Role } from '../users/enums/role.enum';
import { NOT_DELETED, User, UserDocument } from '../users/schemas/user.schema';

/** Who gets operational emails (low stock, daily report). */
@Injectable()
export class AdminAlertsService {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    private readonly config: ConfigService,
  ) {}

  /** ADMIN_ALERT_EMAILS, or every admin who can log in when it's empty. */
  async recipients(): Promise<string[]> {
    const configured = String(this.config.get('ADMIN_ALERT_EMAILS') ?? '')
      .split(',')
      .map((e) => e.trim())
      .filter(Boolean);
    if (configured.length) {
      return configured;
    }
    const admins = await this.userModel
      .find({ role: Role.Admin, blockedAt: null, ...NOT_DELETED }, { email: 1 })
      .lean()
      .exec();
    return admins.map((a) => a.email);
  }
}
