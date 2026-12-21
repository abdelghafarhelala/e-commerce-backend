import {
  INestApplication,
  VERSION_NEUTRAL,
  VersioningType,
} from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

/**
 * Phase 11, Step 3: API versions.
 *
 * Every endpoint lives at /v1/... . A future BREAKING change to one endpoint
 * gets /v2/... for that endpoint only, and /v1 keeps working until no old
 * app uses it (phones update when their owners feel like it).
 *
 * During the move (decision 3), the old addresses (/products, /cart...)
 * still work, with a `Deprecation: true` header; the request logs show who
 * still calls them. A later change removes them.
 */
export const API_VERSION = '1';

/**
 * Addresses that must NEVER move, because something outside us has them
 * written down: the Paymob/XPay dashboards (webhooks), payment sessions
 * already started (the return page), the server platform
 * (health checks), people's bookmarks (API docs, queue dashboard).
 * Their controllers say `version: VERSION_NEUTRAL`.
 */
export const UNVERSIONED_PATHS = [
  '/health',
  '/payments/webhooks',
  '/payments/return',
  '/docs',
  '/admin/queues',
];

const VERSIONED = /^\/v\d+(\/|$)/;

export const isUnversioned = (path: string) =>
  UNVERSIONED_PATHS.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`),
  );

export function enableApiVersions(app: INestApplication): void {
  app.enableVersioning({
    type: VersioningType.URI, // /v1/products
    // [version 1, AND no version]: the old addresses keep working for now.
    defaultVersion: [API_VERSION, VERSION_NEUTRAL],
  });
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (!VERSIONED.test(req.path) && !isUnversioned(req.path)) {
      // The standard header (RFC 9745) for "this address is going away".
      res.setHeader('Deprecation', 'true');
    }
    next();
  });
}
