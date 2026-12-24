import { IMAGE_WIDTHS, imageKeys, incomingKey } from './upload-keys';
import {
  canMoveUpload,
  UploadPurpose,
  UploadStatus,
  uploadStatusesBefore,
} from './upload-state';

/** Phase 7, Step 1: an upload's life, as a table. */
describe('upload state machine', () => {
  const { Pending, Processing, Ready, Rejected, Expired } = UploadStatus;

  it('the normal life: pending → processing → ready', () => {
    expect(canMoveUpload(Pending, Processing)).toBe(true);
    expect(canMoveUpload(Processing, Ready)).toBe(true);
  });

  it('a file that is not a real image: processing → rejected', () => {
    expect(canMoveUpload(Processing, Rejected)).toBe(true);
  });

  it('never finished: pending → expired', () => {
    expect(canMoveUpload(Pending, Expired)).toBe(true);
  });

  it('pending → ready directly is refused: the file was never checked', () => {
    expect(canMoveUpload(Pending, Ready)).toBe(false);
    expect(canMoveUpload(Pending, Rejected)).toBe(false);
  });

  it('a file being checked cannot expire', () => {
    expect(canMoveUpload(Processing, Expired)).toBe(false);
  });

  it('ready, rejected and expired are final', () => {
    for (const from of [Ready, Rejected, Expired]) {
      for (const to of Object.values(UploadStatus)) {
        expect(canMoveUpload(from, to)).toBe(false);
      }
    }
  });

  it('no status moves to itself', () => {
    for (const s of Object.values(UploadStatus)) {
      expect(canMoveUpload(s, s)).toBe(false);
    }
  });

  it('lists the statuses a move may start from (used in update filters)', () => {
    expect(uploadStatusesBefore(Processing)).toEqual([Pending]);
    expect(uploadStatusesBefore(Ready)).toEqual([Processing]);
    expect(uploadStatusesBefore(Pending)).toEqual([]);
  });
});

/** The server chooses every file name, never the app. */
describe('upload keys', () => {
  const id = '6b21a0c4e5f6a7b8c9d0e1f2';

  it('the original waits in incoming/<id>', () => {
    expect(incomingKey(id)).toBe(`incoming/${id}`);
  });

  it('three WebP sizes under images/<id>/', () => {
    expect(imageKeys(id, UploadPurpose.ProductImage)).toEqual({
      small: `images/${id}/200.webp`,
      medium: `images/${id}/600.webp`,
      large: `images/${id}/1200.webp`,
    });
  });

  it('the widths, smallest first', () => {
    expect(Object.values(IMAGE_WIDTHS)).toEqual([200, 600, 1200]);
  });

  it('a banner fills the screen: larger ones', () => {
    expect(imageKeys(id, UploadPurpose.BannerImage).large).toBe(
      `images/${id}/2000.webp`,
    );
  });
});
