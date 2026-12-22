import { countryDefaults } from './defaults.js';

export const ug = {
  countryCode: 'UG',
  currency: 'UGX',
  timeZone: 'Africa/Kampala',
  defaultLocale: 'en',
  phoneCountryCallingCode: '+256',
} as const;
// An organisation chooses its pack; these values are never global defaults.

export function countryPack(code: string) {
  const normalized = code.toUpperCase();
  if (!Object.hasOwn(countryDefaults, normalized)) return undefined;
  const defaults = countryDefaults[normalized];
  if (!defaults) return undefined;
  const [currency, timeZone] = defaults;
  return { countryCode: normalized, currency, timeZone };
}

export function countrySettings(
  previousCode: string,
  nextCode: string,
  currency: string,
  timeZone: string,
) {
  const previous = countryPack(previousCode);
  const next = countryPack(nextCode);
  return {
    currency:
      !currency || currency === previous?.currency
        ? (next?.currency ?? '')
        : currency,
    timeZone:
      !timeZone || timeZone === previous?.timeZone
        ? (next?.timeZone ?? '')
        : timeZone,
  };
}
