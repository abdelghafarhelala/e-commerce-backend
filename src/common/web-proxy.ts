import { createHash, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { NextFunction, Request, Response } from 'express';

export const PROXY_SECRET_HEADER = 'x-proxy-secret';
export const VISITOR_IP_HEADER = 'x-visitor-ip';

/**
 * Our web sites pass their visitors' requests on to this API, so every visitor
 * would seem to have the site's address: one rate limit for all of them. The
 * site tells us the real address in X-Visitor-IP, and proves with a secret
 * that it's really our site.
 *
 * Why not TRUST_PROXY + 1? This API also answers the mobile app directly.
 * There one proxy less stands in between, so anybody could make up an address.
 */
export function visitorBehindWebProxy(secret: string | undefined) {
  const expected = secret ? digest(secret) : null;

  return (req: Request, _res: Response, next: NextFunction) => {
    const sent = req.header(PROXY_SECRET_HEADER);
    const ip = req.header(VISITOR_IP_HEADER);
    // Gone before anything can log it or report it.
    delete req.headers[PROXY_SECRET_HEADER];
    delete req.headers[VISITOR_IP_HEADER];

    if (
      expected &&
      sent &&
      ip &&
      isIP(ip) &&
      timingSafeEqual(digest(sent), expected)
    ) {
      // Express works out req.ip by itself: here we know better.
      Object.defineProperty(req, 'ip', { value: ip, configurable: true });
    }
    next();
  };
}

/** Always the same length, which timingSafeEqual needs. */
const digest = (text: string) => createHash('sha256').update(text).digest();
