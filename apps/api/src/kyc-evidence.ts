import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
} from 'node:crypto';
import { ApiError } from './backend.js';
export const kycDocumentLimit = 512 * 1024;
export type KycCategory =
  'identity_front' | 'identity_back' | 'address' | 'supporting';
export interface KycScope {
  organisation: string;
  version: string;
  client: string;
  owner: string;
  reference: string;
  kind: 'profile' | 'document';
  metadata: string;
}
export interface KycProfile {
  identity_type: 'national_id' | 'passport' | 'refugee_id' | 'other';
  identity_number: string;
  address: string;
  town: string;
  country: string;
  next_of_kin: {
    name: string;
    phone: string;
    relationship: string;
    consent: true;
  };
  consent: true;
}
export function kycHash(value: Buffer | string) {
  return createHash('sha256').update(value).digest('hex');
}
export function kycDate(value: string | null | undefined) {
  if (value === null || value === undefined) return null;
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw new ApiError(422, 'INVALID_KYC_DATE');
  return value;
}
export function validateKycDocument(content: string, mime: string) {
  if (
    content.length > Math.ceil(kycDocumentLimit / 3) * 4 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
      content,
    )
  )
    throw new ApiError(422, 'INVALID_KYC_DOCUMENT');
  const bytes = Buffer.from(content, 'base64');
  if (
    !bytes.length ||
    bytes.length > kycDocumentLimit ||
    bytes.toString('base64') !== content
  )
    throw new ApiError(422, 'INVALID_KYC_DOCUMENT');
  const matches =
    mime === 'application/pdf'
      ? bytes.subarray(0, 5).toString('ascii') === '%PDF-'
      : mime === 'image/png'
        ? bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
        : mime === 'image/jpeg'
          ? bytes.length >= 3 &&
            bytes[0] === 255 &&
            bytes[1] === 216 &&
            bytes[2] === 255
          : false;
  if (!matches) throw new ApiError(422, 'INVALID_KYC_DOCUMENT');
  return { bytes, hash: kycHash(bytes), size: bytes.length };
}
export function normalizeKycProfile(value: KycProfile): KycProfile {
  const clean = (text: unknown, max: number) => {
    if (
      typeof text !== 'string' ||
      !text.trim() ||
      text.length > max ||
      [...text].some(
        (character) =>
          character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
      )
    )
      throw new ApiError(422, 'INVALID_KYC_PROFILE');
    return text.trim();
  };
  if (
    !['national_id', 'passport', 'refugee_id', 'other'].includes(
      value.identity_type,
    ) ||
    value.consent !== true ||
    value.next_of_kin?.consent !== true ||
    !/^\+[1-9]\d{6,14}$/.test(value.next_of_kin.phone) ||
    !/^[A-Z]{2}$/.test(value.country)
  )
    throw new ApiError(422, 'INVALID_KYC_PROFILE');
  return {
    identity_type: value.identity_type,
    identity_number: clean(value.identity_number, 80),
    address: clean(value.address, 500),
    town: clean(value.town, 100),
    country: value.country,
    next_of_kin: {
      name: clean(value.next_of_kin.name, 150),
      phone: value.next_of_kin.phone,
      relationship: clean(value.next_of_kin.relationship, 80),
      consent: true,
    },
    consent: true,
  };
}
function context(scope: KycScope) {
  return Buffer.from(
    JSON.stringify([
      scope.organisation,
      scope.version,
      scope.client,
      scope.owner,
      scope.reference,
      scope.kind,
      scope.metadata,
    ]),
  );
}
function key(master: Buffer, kind: KycScope['kind']) {
  if (master.length !== 32)
    throw new ApiError(503, 'KYC_STORAGE_NOT_CONFIGURED');
  return createHmac('sha256', master).update(`yapesa-kyc-${kind}-v1`).digest();
}
export function sealKyc(bytes: Buffer, master: Buffer, scope: KycScope) {
  if (!bytes.length || bytes.length > kycDocumentLimit)
    throw new ApiError(422, 'KYC_DOCUMENT_LIMIT');
  const iv = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', key(master, scope.kind), iv);
  cipher.setAAD(context(scope));
  const body = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}
export function openKyc(
  raw: string,
  master: Buffer,
  scope: KycScope,
  expectedHash: string,
) {
  try {
    if (
      raw.length > Math.ceil((kycDocumentLimit + 28) / 3) * 4 ||
      !/^[A-Za-z0-9_-]{39,}$/.test(raw)
    )
      throw Error();
    const value = Buffer.from(raw, 'base64url'),
      cipher = createDecipheriv(
        'aes-256-gcm',
        key(master, scope.kind),
        value.subarray(0, 12),
      );
    cipher.setAAD(context(scope));
    cipher.setAuthTag(value.subarray(12, 28));
    const bytes = Buffer.concat([
      cipher.update(value.subarray(28)),
      cipher.final(),
    ]);
    if (kycHash(bytes) !== expectedHash) throw Error();
    return bytes;
  } catch {
    throw new ApiError(409, 'KYC_EVIDENCE_UNAVAILABLE');
  }
}
