import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { EGYPT_MOBILE } from '../../addresses/governorates';
import { ReturnShipping } from '../schemas/shop-settings.schema';

/** An empty field in the form means "nothing": null. */
const EmptyIsNull = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || null : value,
  );

const Text = (longest: number) =>
  applyDecorators(EmptyIsNull(), IsOptional(), IsString(), MaxLength(longest));

/** Only https, and only that site: it becomes a link on every page. */
const LinkTo = (site: string) =>
  applyDecorators(
    EmptyIsNull(),
    IsOptional(),
    MaxLength(300),
    IsUrl({
      protocols: ['https'],
      require_protocol: true,
      disallow_auth: true,
      host_whitelist: [site, new RegExp(`\\.${site.replace('.', '\\.')}$`)],
    }),
  );

/** Only what is sent changes. null, or an empty text: shown nowhere. */
export class UpdateShopSettingsDto {
  @EmptyIsNull()
  @IsOptional()
  @Matches(EGYPT_MOBILE, {
    message: 'whatsapp must be an Egyptian mobile number (01xxxxxxxxx)',
  })
  whatsapp?: string | null;

  /** Also a short number (19123) or one with a city code. */
  @EmptyIsNull()
  @IsOptional()
  @Matches(/^\+?\d{4,15}$/, { message: 'phone must be only digits' })
  phone?: string | null;

  @EmptyIsNull()
  @IsOptional()
  @IsEmail()
  @MaxLength(100)
  email?: string | null;

  @Text(100)
  hoursAr?: string | null;

  @Text(100)
  hoursEn?: string | null;

  @LinkTo('facebook.com')
  facebook?: string | null;

  @LinkTo('instagram.com')
  instagram?: string | null;

  @LinkTo('tiktok.com')
  tiktok?: string | null;

  @Text(120)
  announcementAr?: string | null;

  @Text(120)
  announcementEn?: string | null;

  /** undefined is "not sent"; null is refused: somebody always pays. */
  @IsIn([undefined, ...Object.values(ReturnShipping)])
  returnShipping?: ReturnShipping;

  @Text(1000)
  returnRulesAr?: string | null;

  @Text(1000)
  returnRulesEn?: string | null;

  /** Piasters. 0: a present from the shop. null: not offered. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100_000)
  giftWrapPrice?: number | null;
}
