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
