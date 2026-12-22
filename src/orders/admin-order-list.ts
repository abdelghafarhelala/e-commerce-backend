import { PipelineStage } from 'mongoose';
import { searchWords } from '../common/text/search-text';
import { NOT_SALES, OrderStatus } from './order-state';

/** Sorting the dashboard's order list. */
export enum OrderSort {
  Newest = 'newest',
  Oldest = 'oldest',
  TotalAsc = 'total_asc',
  TotalDesc = 'total_desc',
}

export const ORDER_SORT: Record<OrderSort, Record<string, 1 | -1>> = {
  [OrderSort.Newest]: { createdAt: -1, _id: -1 },
  [OrderSort.Oldest]: { createdAt: 1, _id: 1 },
  [OrderSort.TotalAsc]: { total: 1, _id: -1 },
  [OrderSort.TotalDesc]: { total: -1, _id: -1 },
};

/** The numbers above the dashboard's order list. Money in piasters. */
export interface OrderTotals {
  total: number;
  /** New: somebody has to confirm them. */
  toConfirm: number;
  /** Confirmed, and not delivered yet. */
  inProgress: number;
  /** The same rule as the daily sales report. */
  sales: number;
  /** Where the dashboard's amount slider ends. */
  highestTotal: number;
}

export const NO_ORDERS: OrderTotals = {
  total: 0,
  toConfirm: 0,
  inProgress: 0,
  sales: 0,
  highestTotal: 0,
};

const countOf = (...statuses: OrderStatus[]) => ({
  $sum: { $cond: [{ $in: ['$status', statuses] }, 1, 0] },
});

export const orderTotalsPipeline = (): PipelineStage[] => [
  {
    $group: {
      _id: null,
      total: { $sum: 1 },
      toConfirm: countOf(OrderStatus.Pending),
      inProgress: countOf(
        OrderStatus.Confirmed,
        OrderStatus.Processing,
        OrderStatus.Shipped,
      ),
      sales: {
        $sum: { $cond: [{ $in: ['$status', NOT_SALES] }, 0, '$total'] },
      },
      highestTotal: { $max: '$total' },
    },
  },
  { $project: { _id: 0 } },
];

/** How many orders each status tab of the dashboard's list would show. */
export interface OrderStatusCounts {
  total: number;
  byStatus: Record<OrderStatus, number>;
}

/** Every status is in the answer, also those without orders. */
export function toStatusCounts(
  groups: { _id: OrderStatus; count: number }[],
): OrderStatusCounts {
  const found = new Map(groups.map(({ _id, count }) => [_id, count]));
  const statuses = Object.values(OrderStatus);
  return {
    total: groups.reduce((sum, { count }) => sum + count, 0),
    byStatus: Object.fromEntries(
      statuses.map((status) => [status, found.get(status) ?? 0]),
    ) as Record<OrderStatus, number>,
  };
}

const escapeRegex = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * What one search box can mean: part of an order number, of a phone, or the
 * beginning of the words of a name. (Emails are in another collection: see
 * `emailStart`.) The list finds orders that match ANY of these.
 */
export function orderSearch(text: string): Record<string, unknown>[] {
  const digits = text.replace(/[\s+-]/g, '');
  const onlyDigits = /^\d+$/.test(digits);
  const found: Record<string, unknown>[] = [
    {
      orderNumber: onlyDigits
        ? // "12" is order ...-000012, not every number with a 12 inside.
          { $regex: `-0*${digits}` }
        : { $regex: escapeRegex(text.toUpperCase()) },
    },
  ];
  // Shorter ones are in almost every phone.
  if (onlyDigits && digits.length >= 4) {
    // 010..., 2010... and +2010... are the same phone: compare the rest.
    const phone = digits.replace(/^((00)?20|0)(?=1)/, '');
    found.push({ 'shippingAddress.phone': { $regex: phone } });
  }
  const words = searchWords(text);
  if (words.length > 0) {
    found.push({
      $and: words.map((word) => ({
        'shippingAddress.fullName': {
          $regex: `(^|[^\\p{L}\\p{N}])${anySpelling(word)}`,
          $options: 'i',
        },
      })),
    });
  }
  return found;
}

/** Emails are saved in small letters. */
export const emailStart = (text: string) => ({
  email: { $regex: `^${escapeRegex(text.toLowerCase())}` },
});

/**
 * Names are saved as people wrote them, so the search accepts every way to
 * write the same word: احمد finds أحمد, and فاطمه finds فاطمة. The word comes
 * from searchWords(): only letters and digits, nothing to escape.
 */
function anySpelling(word: string): string {
  const same: Record<string, string> = {
    ا: '[اأإآٱ]',
    ي: '[يى]',
    ه: '[هة]',
  };
  return [...word]
    .map((letter) => `${same[letter] ?? letter}[\\x{064B}-\\x{065F}\\x{0640}]*`)
    .join('');
}
