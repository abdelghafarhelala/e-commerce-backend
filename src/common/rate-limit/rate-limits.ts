const MINUTE = 60;
const HOUR = 60 * MINUTE;

/**
 * Every limit of the app in one place (Phase 8, decision 1).
 * `limit` hits per `seconds`. Route limits count per IP, per route.
 */
export const RATE_LIMITS = {
  /** Any route without its own limit. */
  default: { limit: 300, seconds: MINUTE },
  /** POST /auth/login, right or wrong. */
  login: { limit: 50, seconds: 15 * MINUTE },
  /** WRONG passwords for one email from one IP. */
  loginFailuresIpEmail: { limit: 5, seconds: 15 * MINUTE },
  /** WRONG passwords for one email from anywhere (an attack from many IPs). */
  loginFailuresEmail: { limit: 20, seconds: HOUR },
  register: { limit: 10, seconds: HOUR },
  refresh: { limit: 60, seconds: MINUTE },
  forgotPasswordIp: { limit: 10, seconds: HOUR },
  forgotPasswordEmail: { limit: 3, seconds: HOUR },
  /** POST /auth/verify-email/resend, per user. */
  verifyEmailResend: { limit: 3, seconds: HOUR },
  // Decision 8 (OWASP API6): placed orders per account. Only orders that were
  // really placed count (a 409 "total changed" doesn't).
  checkoutUser: { limit: 10, seconds: HOUR },
  // Placed orders without an account, per visitor. More than for one account:
  // people on the same mobile network can share one address.
  checkoutGuest: { limit: 20, seconds: HOUR },
  /** POST /checkout/guest, placed or refused. */
  checkoutGuestTries: { limit: 60, seconds: 15 * MINUTE },
  /** POST /guest-orders/find, per visitor. */
  findOrder: { limit: 20, seconds: 15 * MINUTE },
  /** WRONG order numbers for one mobile, from anywhere. */
  findOrderFailures: { limit: 10, seconds: HOUR },
  /** POST /store/stock-alerts, per visitor: each one can become an email. */
  stockAlerts: { limit: 20, seconds: HOUR },
  /** POST /cart/coupon/preview (Phase 9): enough to type a code, too few to guess one. */
  couponPreview: { limit: 30, seconds: MINUTE },
} as const;

/** For @Throttle(): our table in the shape @nestjs/throttler wants (ms). */
export const throttle = (rule: { limit: number; seconds: number }) => ({
  default: { limit: rule.limit, ttl: rule.seconds * 1000 },
});
