import assert from 'node:assert/strict';
import test from 'node:test';
import { countryPack, countrySettings } from '@yapesa/country-packs';

test('country setup suggests unambiguous defaults worldwide', () => {
  assert.deepEqual(countryPack('sn'), {
    countryCode: 'SN',
    currency: 'XOF',
    timeZone: 'Africa/Dakar',
  });
  assert.equal(countryPack('EG')?.currency, 'EGP');
  assert.equal(countryPack('JP')?.timeZone, 'Asia/Tokyo');
  assert.equal(countryPack('US')?.currency, 'USD');
  assert.equal(countryPack('US')?.timeZone, '');
  assert.equal(countryPack('ZW')?.currency, '');
  assert.equal(countryPack('ZZ'), undefined);
  assert.equal(countryPack('__proto__'), undefined);
});

test('changing country updates suggested settings and preserves overrides', () => {
  assert.deepEqual(countrySettings('KE', 'JP', 'KES', 'Africa/Nairobi'), {
    currency: 'JPY',
    timeZone: 'Asia/Tokyo',
  });
  assert.deepEqual(countrySettings('KE', 'ZZ', 'USD', 'Etc/UTC'), {
    currency: 'USD',
    timeZone: 'Etc/UTC',
  });
  assert.deepEqual(countrySettings('KE', 'ZZ', 'KES', 'Africa/Nairobi'), {
    currency: '',
    timeZone: '',
  });
});
