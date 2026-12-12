import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
  kycDocumentLimit,
  kycHash,
  normalizeKycProfile,
  openKyc,
  sealKyc,
  validateKycDocument,
  type KycScope,
} from './kyc-evidence.js';
const scope: KycScope = {
  organisation: 'org-a',
  version: 'version-a',
  client: '17',
  owner: 'person-a',
  reference: 'document-a',
  kind: 'document',
  metadata: 'bound-metadata',
};
test('private KYC evidence binds tenant, connection, owner, document, purpose and metadata', () => {
  const key = randomBytes(32),
    bytes = Buffer.from('%PDF-1.7\nSynthetic identification evidence'),
    sealed = sealKyc(bytes, key, scope);
  assert.deepEqual(openKyc(sealed, key, scope, kycHash(bytes)), bytes);
  for (const patch of [
    { organisation: 'org-b' },
    { version: 'version-b' },
    { client: '18' },
    { owner: 'person-b' },
    { reference: 'document-b' },
    { kind: 'profile' as const },
    { metadata: 'changed' },
  ])
    assert.throws(() =>
      openKyc(sealed, key, { ...scope, ...patch }, kycHash(bytes)),
    );
  assert.throws(() => openKyc(sealed, randomBytes(32), scope, kycHash(bytes)));
  assert.throws(() => openKyc(sealed, key, scope, '0'.repeat(64)));
});
test('KYC uploads reject active web formats, mismatched signatures, noncanonical encoding and oversized files', () => {
  const pdf = Buffer.from('%PDF-1.7\nSynthetic');
  assert.equal(
    validateKycDocument(pdf.toString('base64'), 'application/pdf').hash,
    kycHash(pdf),
  );
  for (const [value, mime] of [
    [pdf.toString('base64'), 'text/html'],
    [Buffer.from('<svg/>').toString('base64'), 'image/png'],
    [pdf.toString('base64') + '\n', 'application/pdf'],
    ['', 'application/pdf'],
    [Buffer.alloc(kycDocumentLimit + 1).toString('base64'), 'application/pdf'],
  ])
    assert.throws(() => validateKycDocument(value!, mime!));
});
test('KYC profiles preserve names and identity values as text and require explicit next-of-kin consent', () => {
  const profile = {
    identity_type: 'national_id' as const,
    identity_number: '001234567890',
    address: 'Synthetic village',
    town: 'Synthetic town',
    country: 'UG',
    next_of_kin: {
      name: 'Synthetic contact',
      phone: '+256700123456',
      relationship: 'Sibling',
      consent: true as const,
    },
    consent: true as const,
  };
  assert.equal(normalizeKycProfile(profile).identity_number, '001234567890');
  assert.throws(() =>
    normalizeKycProfile({
      ...profile,
      next_of_kin: {
        ...profile.next_of_kin,
        consent: false as unknown as true,
      },
    }),
  );
  assert.throws(() =>
    normalizeKycProfile({ ...profile, identity_number: 'unsafe\u0000value' }),
  );
});
