/**
 * The life of one uploaded file (Phase 7). Only these moves are allowed,
 * and every update puts the allowed "from" statuses in its filter (like
 * orders and payments), so the DATABASE refuses a wrong move.
 *
 *   pending ──(file is there)──► processing ──(job OK)──► ready
 *      │                              │
 *      └──(never finished)──► expired └──(not a real image)──► rejected
 *
 * - pending:    we gave an upload link; the file may or may not be there.
 * - processing: the file arrived; the background job is checking it.
 * - ready:      checked, small copies made. Only ready images can be used.
 * - rejected:   not an image, too many pixels... (rejectedReason says why).
 * - expired:    the app never said "done". Nothing to keep.
 */
export enum UploadStatus {
  Pending = 'pending',
  Processing = 'processing',
  Ready = 'ready',
  Rejected = 'rejected',
  Expired = 'expired',
}

export const UPLOAD_TRANSITIONS: Record<UploadStatus, readonly UploadStatus[]> =
  {
    [UploadStatus.Pending]: [UploadStatus.Processing, UploadStatus.Expired],
    [UploadStatus.Processing]: [UploadStatus.Ready, UploadStatus.Rejected],
    [UploadStatus.Ready]: [],
    [UploadStatus.Rejected]: [],
    [UploadStatus.Expired]: [],
  };

export function canMoveUpload(from: UploadStatus, to: UploadStatus) {
  return UPLOAD_TRANSITIONS[from].includes(to);
}

/** Every status `to` may be reached from: goes into the update's filter. */
export function uploadStatusesBefore(to: UploadStatus): UploadStatus[] {
  return (Object.keys(UPLOAD_TRANSITIONS) as UploadStatus[]).filter((from) =>
    canMoveUpload(from, to),
  );
}

/** What the file will be used for. Decides who may attach it (Step 5). */
export enum UploadPurpose {
  /** Products and their variants. */
  ProductImage = 'product-image',
  CategoryImage = 'category-image',
  /** The home page's banner and occasions. */
  BannerImage = 'banner-image',
}
