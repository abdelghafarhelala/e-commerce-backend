import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { currentRequest } from '../common/request-context';
import { withoutSecrets, type Changes } from './audit-changes';
import {
  AuditLog,
  AuditLogDocument,
  type AuditActor,
} from './schemas/audit-log.schema';

/** What JwtStrategy puts on req.user. */
interface LoggedInUser {
  userId: string;
  role: string;
}

export interface AuditEntry {
  action: string;
  target: { kind: string; id: string | Types.ObjectId };
  changes?: Changes;
}

/**
 * The audit log (Phase 8, Step 7). Services call record() INSIDE the
 * transaction of the change it describes: if the change rolls back, so does
 * the line; if the line can't be written, the change rolls back.
 *
 * The actor comes from the request (the verified token), never from the body.
 */
@Injectable()
export class AuditService {
  constructor(
    @InjectModel(AuditLog.name)
    private readonly auditModel: Model<AuditLogDocument>,
  ) {}

  async record(
    entry: AuditEntry,
    session: ClientSession | null,
  ): Promise<void> {
    const context = currentRequest();
    await this.auditModel.create(
      [
        {
          action: entry.action,
          actor: this.actor(),
          target: { kind: entry.target.kind, id: String(entry.target.id) },
          changes: entry.changes
            ? (withoutSecrets(entry.changes) as Changes)
            : undefined,
          requestId: context?.requestId ?? null,
        },
      ],
      { session },
    );
  }

  private actor(): AuditActor {
    const request = currentRequest()?.request;
    const user = request?.user as LoggedInUser | undefined;
    if (!request) {
      return { userId: null, role: 'system', ip: null };
    }
    return {
      userId: user?.userId ?? null,
      role: user?.role ?? 'guest',
      ip: request.ip ?? null,
    };
  }
}
