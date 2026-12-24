import {
  bannerStates,
  type DatedBanner,
  newestStartFirst,
} from './banner-rules';
import { BannerPlace } from './schemas/banner.schema';

const day = (text: string) => new Date(`${text}T00:00:00Z`);
const now = day('2027-03-10');
const banner = (more: Partial<DatedBanner> = {}): DatedBanner => ({
  place: BannerPlace.Top,
  isActive: true,
  startsAt: null,
  endsAt: null,
  createdAt: day('2027-01-01'),
  ...more,
});
const winter = banner({
  startsAt: day('2026-12-01'),
  endsAt: day('2027-04-01'),
});
const eid = banner({ startsAt: day('2027-03-08'), endsAt: day('2027-03-13') });
const always = banner({ createdAt: day('2027-03-09') });

describe('which banner is shown', () => {
  it('the one that started last, whatever the order in the list', () => {
    expect(bannerStates([winter, eid, always], now)).toEqual([
      'behind',
      'live',
      'behind',
    ]);
    expect(bannerStates([always, eid, winter], now)[1]).toBe('live');
  });

  it('winter comes back by itself after the holiday', () => {
    expect(bannerStates([winter, eid], day('2027-03-13'))).toEqual([
      'live',
      'ended',
    ]);
  });

  it('one without a first day is only shown when no dated one is', () => {
    expect(bannerStates([winter, always], day('2027-04-01'))).toEqual([
      'ended',
      'live',
    ]);
  });

  it('without days: the newest', () => {
    const older = banner();
    expect([older, always].sort(newestStartFirst)).toEqual([always, older]);
  });

  it('the first moment counts, the last moment is over', () => {
    const one = banner({ startsAt: now, endsAt: day('2027-03-11') });
    expect(bannerStates([one], now)).toEqual(['live']);
    expect(bannerStates([one], day('2027-03-09'))).toEqual(['scheduled']);
    expect(bannerStates([one], day('2027-03-11'))).toEqual(['ended']);
  });

  it('one that is off hides nothing', () => {
    expect(bannerStates([{ ...eid, isActive: false }, winter], now)).toEqual([
      'off',
      'live',
    ]);
  });

  it('occasions are all shown, beside each other', () => {
    const occasion = { ...eid, place: BannerPlace.Occasion };
    expect(bannerStates([occasion, { ...occasion }, winter], now)).toEqual([
      'live',
      'live',
      'live',
    ]);
  });
});
