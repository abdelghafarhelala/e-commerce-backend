import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import {
  cursorFilter,
  decodeCursor,
  NEWEST_FIRST,
  toCursorPage,
  type CursorPage,
} from '../common/pagination/cursor';
import { currentRequest } from '../common/request-context';
import { withoutSecrets, type Changes } from './audit-changes';
import {
  AuditLog,
  AuditLogDocument,
  type AuditActor,
} from './schemas/audit-log.schema';
import type { AuditQueryDto } from './dto/audit-query.dto';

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

  /** GET /admin/audit: newest first, filtered, cursor paging. */
  async list(
    query: AuditQueryDto,
  ): Promise<CursorPage<Record<string, unknown>>> {
    const limit = query.limit ?? 20;
    const filter: Record<string, unknown> = {};
    if (query.targetKind) filter['target.kind'] = query.targetKind;
    if (query.targetId) filter['target.id'] = query.targetId;
    if (query.actor) filter['actor.userId'] = query.actor;
    if (query.after)
      Object.assign(filter, cursorFilter(decodeCursor(query.after)));
    const rows = await this.auditModel
      .find(filter)
      .sort(NEWEST_FIRST)
      .limit(limit + 1)
      .lean()
      .exec();
    const page = toCursorPage(rows, limit);
    return {
      ...page,
      data: page.data.map((row) => {
        const { _id, ...line } = row;
        delete (line as { __v?: number }).__v;
        return { ...line, id: String(_id) };
      }),
    };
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
