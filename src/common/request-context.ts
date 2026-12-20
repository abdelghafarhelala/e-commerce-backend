import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

/**
 * "Which request is this code running for?" without passing `req` through
 * every function. AsyncLocalStorage keeps one small object per request,
 * reachable from anywhere that request's code goes (services, transactions).
 * Used by the audit log (Phase 8, Step 7): who, from which IP, which request.
 */
export interface RequestContext {
  requestId: string;
  /** Read lazily: the login (req.user) is only known after the guards ran. */
  request: Request;
}

const storage = new AsyncLocalStorage<RequestContext>();

export const REQUEST_ID_HEADER = 'X-Request-Id';
/** A client's own id is kept only if it's short and plain. */
const SAFE_ID = /^[A-Za-z0-9._-]{1,64}$/;

/**
 * Express middleware: gives each request an id (the client's X-Request-Id if
 * it's safe, else a new UUID) and sends it back in the answer, so a support
 * question ("it failed at 10:02") can be matched to log and audit lines.
 */
export function requestContext() {
  return (req: Request, res: Response, next: NextFunction) => {
    const sent = req.header(REQUEST_ID_HEADER);
    const requestId = sent && SAFE_ID.test(sent) ? sent : randomUUID();
    res.setHeader(REQUEST_ID_HEADER, requestId);
    storage.run({ requestId, request: req }, next);
  };
}

/** The current request, or undefined (a queue job, a script, a test). */
export function currentRequest(): RequestContext | undefined {
  return storage.getStore();
}
