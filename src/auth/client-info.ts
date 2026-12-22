import type { Request } from 'express';
import type { ClientInfo } from './auth.service';

export function clientInfo(req: Request): ClientInfo {
  return { userAgent: req.headers['user-agent'], ip: req.ip };
}
