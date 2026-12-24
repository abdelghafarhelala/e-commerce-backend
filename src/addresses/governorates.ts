/**
 * Egypt's 27 governorates. A fixed list (not free text) so shipping fees or
 * delivery zones per governorate are possible later, and reports can group by it.
 */
export enum Governorate {
  Alexandria = 'alexandria',
  Aswan = 'aswan',
  Assiut = 'assiut',
  Beheira = 'beheira',
  BeniSuef = 'beni-suef',
  Cairo = 'cairo',
  Dakahlia = 'dakahlia',
  Damietta = 'damietta',
  Fayoum = 'fayoum',
  Gharbia = 'gharbia',
  Giza = 'giza',
  Ismailia = 'ismailia',
  KafrElSheikh = 'kafr-el-sheikh',
  Luxor = 'luxor',
  Matrouh = 'matrouh',
  Menofia = 'menofia',
  Minya = 'minya',
  NewValley = 'new-valley',
  NorthSinai = 'north-sinai',
  PortSaid = 'port-said',
  Qalyubia = 'qalyubia',
  Qena = 'qena',
  RedSea = 'red-sea',
  Sharkia = 'sharkia',
  Sohag = 'sohag',
  SouthSinai = 'south-sinai',
  Suez = 'suez',
}

/** Egyptian mobile: 01[0125]XXXXXXXX or +201[0125]XXXXXXXX. */
export const EGYPT_MOBILE = /^(\+20|0)1[0125]\d{8}$/;

/** The two ways to write one mobile, as they are in the database. */
export const mobileForms = (phone: string): [string, string] => {
  const local = phone.replace(/^\+2/, '');
  return [local, `+2${local}`];
};
/** Always 01..., to compare two of them. */
export const localMobile = (phone: string): string => mobileForms(phone)[0];
