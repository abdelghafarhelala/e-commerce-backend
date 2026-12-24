import { OmitType, PartialType } from '@nestjs/mapped-types';
import { CreateBannerDto } from './create-banner.dto';

/** The place can't change: its pictures have another shape. */
export class UpdateBannerDto extends PartialType(
  OmitType(CreateBannerDto, ['place'] as const),
  // null is not "not sent": a title or a picture can't be taken away.
  { skipNullProperties: false },
) {}
