import { createBullBoard } from '@bull-board/api';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { ExpressAdapter } from '@bull-board/express';
import { getQueueToken } from '@nestjs/bullmq';
import { INestApplication } from '@nestjs/common';
import { Queue } from 'bullmq';
import type { NextFunction, Request, Response } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { ALL_QUEUES } from './queues';

export const DASHBOARD_PATH = '/admin/queues';

/**
 * Bull Board at /admin/queues: see waiting/failed jobs, retry them, read
 * errors. It can delete jobs too, so it's never public: basic auth (user
 * "admin"), and without QUEUE_DASHBOARD_PASSWORD it isn't mounted at all.
 * Call before app.listen()/init (Nest adds its 404 handler at init).
 */
export function setupQueueDashboard(
  app: INestApplication,
  password: string | undefined,
): void {
  if (!password) {
    return;
  }
  const serverAdapter = new ExpressAdapter();
  serverAdapter.setBasePath(DASHBOARD_PATH);
  createBullBoard({
    queues: ALL_QUEUES.map(
      (name) => new BullMQAdapter(app.get<Queue>(getQueueToken(name))),
    ),
    serverAdapter,
  });
  app.use(
    DASHBOARD_PATH,
    basicAuth('admin', password),
    serverAdapter.getRouter(),
  );
}

function basicAuth(user: string, password: string) {
  const expected = Buffer.from(`${user}:${password}`);
  return (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers.authorization ?? '';
    const given = header.startsWith('Basic ')
      ? Buffer.from(header.slice(6), 'base64')
      : Buffer.alloc(0);
    // Constant-time compare (same reason as webhook signatures).
    const ok =
      given.length === expected.length && timingSafeEqual(given, expected);
    if (ok) {
      return next();
    }
    res.setHeader('WWW-Authenticate', 'Basic realm="queues"');
    res.status(401).send('Authentication required');
  };
}
