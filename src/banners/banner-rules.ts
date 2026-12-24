import { type Banner, BannerPlace } from './schemas/banner.schema';

/** Pure functions, so every case is a fast test (banner-rules.spec.ts). */

/** The website's answer. A category change also deletes it: it has its slug. */
export const BANNERS_CACHE_KEY = 'banners';

export type DatedBanner = Pick<
  Banner,
  'place' | 'isActive' | 'startsAt' | 'endsAt' | 'createdAt'
>;

/** Is it on the website now, or why not? */
export type BannerState = 'live' | 'behind' | 'scheduled' | 'ended' | 'off';

/** Without a first day it started "always ago": after all the others. */
export const newestStartFirst = (a: DatedBanner, b: DatedBanner): number =>
  (b.startsAt?.getTime() ?? 0) - (a.startsAt?.getTime() ?? 0) ||
  b.createdAt.getTime() - a.createdAt.getTime();

export const isOn = (one: DatedBanner, now: Date): boolean =>
  one.isActive &&
  (!one.startsAt || one.startsAt <= now) &&
  (!one.endsAt || one.endsAt > now);

/**
 * There is room for one big banner. The one that started last wins, so a
 * holiday covers the winter, and the winter comes back by itself.
 */
export const topNow = <T extends DatedBanner>(all: T[], now: Date) =>
  all
    .filter((one) => one.place === BannerPlace.Top && isOn(one, now))
    .sort(newestStartFirst)[0] as T | undefined;

/** One for each, in the same order. */
export function bannerStates(all: DatedBanner[], now: Date): BannerState[] {
  const top = topNow(all, now);
  return all.map((one) => {
    if (!one.isActive) return 'off';
    if (one.startsAt && one.startsAt > now) return 'scheduled';
    if (one.endsAt && one.endsAt <= now) return 'ended';
    return one.place === BannerPlace.Occasion || one === top
      ? 'live'
      : 'behind';
  });
}
