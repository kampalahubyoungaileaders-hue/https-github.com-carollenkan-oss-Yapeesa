import { createHash } from 'node:crypto';
import { ApiError, object } from './backend.js';
import { fineractJson } from './fineract.js';

const entities = new Set([
  'CLIENT',
  'SAVINGSACCOUNT',
  'LOAN',
  'SHAREACCOUNT',
  'SHAREPRODUCT',
  'SAVINGSPRODUCT',
  'LOANPRODUCT',
  'TELLER',
  'CASHIER',
  'GLCLOSURE',
]);
export function requireNewDispatch(status: unknown) {
  if (status !== 'new') throw new ApiError(409, 'FINERACT_OUTCOME_UNCERTAIN');
}
export function nativeAuditEvidence(value: unknown, expected: string) {
  const row = object(value);
  const reference = (v: unknown) =>
    typeof v === 'string' && /^[1-9]\d{0,18}$/.test(v);
  if (
    row['id'] !== expected ||
    !reference(expected) ||
    typeof row['entityName'] !== 'string' ||
    !entities.has(row['entityName']) ||
    typeof row['commandAsJson'] !== 'string'
  )
    throw new ApiError(422, 'SACCO_AUDIT_NOT_SUPPORTED');
  const proof: Record<string, string> = { audit_id: expected };
  for (const [native, key] of [
    ['actionName', 'action'],
    ['entityName', 'entity'],
    ['maker', 'maker'],
    ['processingResult', 'processing_result'],
  ] as const) {
    const v = row[native];
    // Pinned native audit joins an enum label that can be absent. Preserve the
    // unknown state explicitly; never infer posting success from this audit.
    if (native === 'processingResult' && (v === undefined || v === null)) {
      proof[key] = 'not_reported';
      continue;
    }
    if (typeof v !== 'string' || !v.length || v.length > 200)
      throw new ApiError(502, 'INVALID_FINERACT_RESPONSE', [native]);
    proof[key] = v;
  }
  for (const [native, key] of [
    ['resourceId', 'resource_id'],
    ['subresourceId', 'sub_resource_id'],
  ] as const) {
    const v = row[native];
    // Zero-valued optional slots are not valid linked record references.
    if (v !== undefined && v !== null && v !== '0') {
      if (!reference(v))
        throw new ApiError(502, 'INVALID_FINERACT_RESPONSE', [native]);
      proof[key] = v as string;
    }
  }
  const command = object(fineractJson(row['commandAsJson']));
  // Store a fingerprint, not the audit's customer data. The authorised reviewer
  // can inspect the command transiently. Native detail reads can replace IDs
  // with display labels; this hash is not claimed to equal our dispatch hash.
  proof['body_hash'] = createHash('sha256')
    .update(JSON.stringify(command))
    .digest('hex');
  const evidenceHash = createHash('sha256')
    .update(JSON.stringify(proof))
    .digest('hex');
  return { proof, evidenceHash, command };
}
