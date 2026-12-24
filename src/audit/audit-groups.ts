/**
 * What the lines are about, as the dashboard shows it: a size belongs to its
 * product, and what the server does by itself is "system".
 */
export const AUDIT_GROUPS = {
  products: ['product', 'variant'],
  orders: ['order', 'return'],
  users: ['user'],
  categories: ['category'],
  coupons: ['coupon'],
  // And the other settings of the shop: together, "what the owner sets".
  delivery: ['delivery', 'settings', 'banner'],
  reviews: ['review'],
  system: ['uploads', 'job'],
} as const satisfies Record<string, readonly string[]>;

export type AuditGroup = keyof typeof AUDIT_GROUPS;
export const auditGroups = Object.keys(AUDIT_GROUPS) as AuditGroup[];

export const groupOf = (kind: string): AuditGroup | undefined =>
  auditGroups.find((group) =>
    (AUDIT_GROUPS[group] as readonly string[]).includes(kind),
  );
