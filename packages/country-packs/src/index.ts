export const ug = {
  countryCode: 'UG',
  currency: 'UGX',
  timeZone: 'Africa/Kampala',
  defaultLocale: 'en',
  phoneCountryCallingCode: '+256',
} as const;
// An organisation chooses its pack; these values are never global defaults.

const countryPacks = {
  UG: ug,
  KE: {
    countryCode: 'KE',
    currency: 'KES',
    timeZone: 'Africa/Nairobi',
    defaultLocale: 'en',
    phoneCountryCallingCode: '+254',
  },
  TZ: {
    countryCode: 'TZ',
    currency: 'TZS',
    timeZone: 'Africa/Dar_es_Salaam',
    defaultLocale: 'sw',
    phoneCountryCallingCode: '+255',
  },
  RW: {
    countryCode: 'RW',
    currency: 'RWF',
    timeZone: 'Africa/Kigali',
    defaultLocale: 'rw',
    phoneCountryCallingCode: '+250',
  },
} as const;

export function countryPack(code: string) {
  const normalized = code.toUpperCase();
  return Object.hasOwn(countryPacks, normalized)
    ? countryPacks[normalized as keyof typeof countryPacks]
    : undefined;
}
