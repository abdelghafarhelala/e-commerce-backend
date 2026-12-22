import { PipelineStage } from 'mongoose';
import { wordStart } from '../common/text/search-filter';
import { searchWords } from '../common/text/search-text';
import {
  AdminReviewQueryDto,
  ReviewSort,
  ReviewStatus,
} from './dto/review.dto';

/** The numbers above the dashboard's review list. */
export interface ReviewTotals {
  /** The hidden ones too. */
  total: number;
  /** What customers see: without the hidden ones. null: there are none. */
  average: number | null;
  /** 1 or 2 stars, and customers see them. */
  low: number;
  hidden: number;
}

/** How many reviews each tab of the dashboard's list would show. */
export interface ReviewStatusCounts {
  total: number;
  shown: number;
  hidden: number;
}

export const REVIEW_SORT: Record<ReviewSort, Record<string, 1 | -1>> = {
  [ReviewSort.Newest]: { createdAt: -1, _id: -1 },
  [ReviewSort.Oldest]: { createdAt: 1, _id: 1 },
};

/** The list's filters as a query. */
export function reviewFilter({
  status,
  rating,
  search,
}: AdminReviewQueryDto): Record<string, unknown> {
  const filter: Record<string, unknown> = {};
  if (status) {
    filter.hiddenAt = status === ReviewStatus.Hidden ? { $ne: null } : null;
  }
  if (rating) filter.rating = rating;
  if (search) {
    const words = searchWords(search);
    // Every word has to be somewhere. Only "!!!": nothing to find.
    if (words.length === 0) filter._id = { $in: [] };
    else {
      filter.$and = words.map((word) => ({
        $or: ['authorName', 'title', 'body'].map((field) => ({
          [field]: wordStart(word),
        })),
      }));
    }
  }
  return filter;
}

const isHidden = { $gt: ['$hiddenAt', null] };
const countIf = (condition: object) => ({ $sum: { $cond: [condition, 1, 0] } });

export const reviewStatusPipeline = (
  query: AdminReviewQueryDto,
): PipelineStage[] => [
  { $match: reviewFilter({ ...query, status: undefined }) },
  { $group: { _id: null, total: { $sum: 1 }, hidden: countIf(isHidden) } },
];

export const reviewTotalsPipeline = (): PipelineStage[] => [
  {
    $group: {
      _id: null,
      total: { $sum: 1 },
      hidden: countIf(isHidden),
      low: countIf({ $and: [{ $not: isHidden }, { $lte: ['$rating', 2] }] }),
      // $avg leaves out what is not a number.
      average: { $avg: { $cond: [isHidden, null, '$rating'] } },
    },
  },
  { $project: { _id: 0 } },
];
