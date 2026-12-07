import { randomUUID } from 'node:crypto';
import { ApiError, object } from './backend.js';
// The pinned metadata reader compares index names case-sensitively, while
// table creation lowercases their prefix. Keep the fixed name lowercase so
// unique constraints can be verified through the native API without guessing.
export const kycTableName = 'yapesa_kyc_review_v1';
export const kycNativePermissions = [
  `READ_${kycTableName}`,
  `CREATE_${kycTableName}`,
] as const;
export const kycNativeColumns = [
  { name: 'submission_ref', length: 36, unique: true },
  { name: 'review_hash', length: 64 },
  { name: 'evidence_hash', length: 64 },
  { name: 'profile_hash', length: 64 },
  { name: 'reviewer_user', length: 19 },
  { name: 'reviewed_at', length: 32 },
  { name: 'outcome', length: 12 },
] as const;
export type KycNativeRequest = (
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  body?: unknown,
  key?: string,
) => Promise<unknown>;
function array(value: unknown) {
  if (!Array.isArray(value))
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  return value.map(object);
}
export async function inspectKycTable(request: KycNativeRequest) {
  const rows = array(await request('GET', 'datatables?apptable=m_client')),
    matches = rows.filter((r) => r['registeredTableName'] === kycTableName);
  if (!matches.length) return { status: 'missing' as const };
  if (matches.length !== 1)
    throw new ApiError(409, 'KYC_NATIVE_SCHEMA_CONFLICT');
  const table = object(await request('GET', `datatables/${kycTableName}`)),
    headers = array(table['columnHeaderData']);
  const names = headers.map((c) => c['columnName']);
  if (
    table['applicationTableName'] !== 'm_client' ||
    table['entitySubType'] !== 'PERSON' ||
    table['registeredTableName'] !== kycTableName ||
    names.length !== kycNativeColumns.length + 4 ||
    new Set(names).size !== names.length ||
    ![
      'id',
      'client_id',
      'created_at',
      'updated_at',
      ...kycNativeColumns.map((c) => c.name),
    ].every((n) => names.includes(n)) ||
    !headers.some(
      (c) => c['columnName'] === 'id' && c['isColumnPrimaryKey'] === true,
    ) ||
    headers.some(
      (c) =>
        c['columnName'] === 'client_id' && c['isColumnPrimaryKey'] === true,
    )
  )
    throw new ApiError(409, 'KYC_NATIVE_SCHEMA_CONFLICT');
  for (const column of kycNativeColumns) {
    const h = headers.find((c) => c['columnName'] === column.name)!;
    if (
      h['columnDisplayType'] !== 'STRING' ||
      String(h['columnLength']) !== String(column.length) ||
      h['isColumnNullable'] !== false ||
      ('unique' in column && h['isColumnUnique'] !== true)
    )
      throw new ApiError(409, 'KYC_NATIVE_SCHEMA_CONFLICT');
  }
  const policies = array(
    await request('GET', 'permissions?makerCheckerable=true'),
  ).filter((p) => p['code'] === kycNativePermissions[1]);
  if (policies.length !== 1 || typeof policies[0]!['selected'] !== 'boolean')
    throw new ApiError(409, 'KYC_NATIVE_APPROVAL_CONFIGURATION');
  return {
    status: 'current' as const,
    approval_ready: policies[0]!['selected'] === false,
  };
}
export async function installKycTable(request: KycNativeRequest) {
  const before = await inspectKycTable(request);
  const created = before.status === 'missing';
  if (created)
    await request(
      'POST',
      'datatables',
      {
        datatableName: kycTableName,
        apptableName: 'm_client',
        entitySubType: 'PERSON',
        multiRow: true,
        columns: kycNativeColumns.map((c) => ({
          name: c.name,
          type: 'String',
          length: c.length,
          mandatory: true,
          ...('unique' in c ? { unique: true } : {}),
        })),
      },
      randomUUID(),
    );
  let after = await inspectKycTable(request);
  if (after.status !== 'current')
    throw new ApiError(409, 'KYC_NATIVE_SETUP_UNCONFIRMED');
  // Only this dedicated metadata table uses the independent Yapesa evidence
  // review. No financial native maker/checker permission is changed.
  if (!after.approval_ready) {
    await request(
      'PUT',
      'permissions',
      { permissions: { [kycNativePermissions[1]]: false } },
      randomUUID(),
    );
    after = await inspectKycTable(request);
  }
  if (after.status !== 'current' || !after.approval_ready)
    throw new ApiError(409, 'KYC_NATIVE_APPROVAL_CONFIGURATION');
  return { ...after, created };
}
export interface KycNativeClaim {
  client: string;
  row: Record<string, string>;
  dispatch_id: string;
  dispatch: boolean;
}
export async function reconcileNativeKyc(
  request: KycNativeRequest,
  claim: KycNativeClaim,
) {
  if (
    !/^[1-9]\d{0,18}$/.test(claim.client) ||
    !/^[a-f0-9-]{36}$/.test(claim.dispatch_id) ||
    Object.keys(claim.row).length !== kycNativeColumns.length ||
    !kycNativeColumns.every(
      (c) =>
        typeof claim.row[c.name] === 'string' &&
        claim.row[c.name]!.length <= c.length,
    )
  )
    throw new ApiError(502, 'INVALID_BACKEND_RESPONSE');
  const path = `datatables/${kycTableName}/${claim.client}`;
  async function observe() {
    const found = array(await request('GET', path)).filter(
      (r) => r['submission_ref'] === claim.row['submission_ref'],
    );
    if (found.length > 1) throw new ApiError(409, 'KYC_NATIVE_RECORD_CONFLICT');
    if (!found.length) return null;
    const row = found[0]!;
    if (
      row['client_id'] !== claim.client ||
      typeof row['id'] !== 'string' ||
      !/^[1-9]\d{0,18}$/.test(row['id']) ||
      !kycNativeColumns.every((c) => row[c.name] === claim.row[c.name])
    )
      throw new ApiError(409, 'KYC_NATIVE_RECORD_CONFLICT');
    return row['id'];
  }
  const before = await observe();
  if (before) return { status: 'confirmed' as const, native_id: before };
  // A durable attempt predates dispatch. A later call may only reconcile reads;
  // even a missing row does not prove a lost write was never accepted/queued.
  if (!claim.dispatch) return { status: 'unconfirmed' as const };
  await request('POST', path, claim.row, claim.dispatch_id);
  const after = await observe();
  return after
    ? { status: 'confirmed' as const, native_id: after }
    : { status: 'unconfirmed' as const };
}
