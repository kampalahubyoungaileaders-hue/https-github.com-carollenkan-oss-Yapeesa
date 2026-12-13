import { createHash } from 'node:crypto';
import { ApiError, object, textField } from './backend.js';
import { fineractMinor } from './fineract.js';
const minimum = -(2n ** 63n),
  maximum = 2n ** 63n - 1n;
function bounded(v: bigint) {
  if (v < minimum || v > maximum)
    throw new ApiError(422, 'SACCO_CASH_COUNT_LIMIT');
  return v.toString();
}
export function cashAssignmentDate(v: unknown) {
  const value =
    Array.isArray(v) &&
    v.length === 3 &&
    v.every((x) => typeof x === 'string' && /^\d+$/.test(x))
      ? `${v[0]}-${String(v[1]).padStart(2, '0')}-${String(v[2]).padStart(2, '0')}`
      : v;
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(new Date(value + 'T00:00:00Z').getTime()) ||
    new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) !== value
  )
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  return value;
}
export function physicalCash(value: unknown, digits: number) {
  if (
    !Number.isInteger(digits) ||
    digits < 0 ||
    digits > 6 ||
    typeof value !== 'string' ||
    !/^(?:0|[1-9]\d{0,29})(?:\.\d{1,6})?$/.test(value)
  )
    throw new ApiError(400, 'INVALID_SACCO_CASH_COUNT');
  try {
    return bounded(BigInt(fineractMinor(value, digits)));
  } catch (e) {
    if (
      e instanceof ApiError &&
      ['INVALID_FINERACT_AMOUNT', 'FINERACT_FRACTIONAL_MINOR_UNIT'].includes(
        e.code,
      )
    )
      throw new ApiError(422, 'SACCO_CASH_COUNT_PRECISION');
    throw e;
  }
}
export function cashCountEvidence(
  identity: {
    organisation: string;
    version: string;
    endpoint_hash: string;
    teller: string;
    cashier: string;
    staff: string;
    currency: string;
    digits: number;
  },
  assignment: unknown,
  raw: unknown,
) {
  const a = object(assignment),
    r = object(raw),
    start = cashAssignmentDate(a['startDate']),
    end = cashAssignmentDate(a['endDate']);
  if (start !== end) throw new ApiError(422, 'SACCO_DAILY_ASSIGNMENT_REQUIRED');
  if (
    a['id'] !== identity.cashier ||
    a['tellerId'] !== identity.teller ||
    a['staffId'] !== identity.staff ||
    r['tellerId'] !== identity.teller ||
    r['cashierId'] !== identity.cashier ||
    r['currency'] !== identity.currency ||
    r['source'] !== 'verified-native-cash-report-v1'
  )
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  const totals: Record<string, string> = {};
  for (const [field, key] of [
    ['sumCashAllocation', 'allocated'],
    ['sumInwardCash', 'inward'],
    ['sumOutwardCash', 'outward'],
    ['sumCashSettlement', 'settled'],
    ['netCash', 'expected'],
  ] as const) {
    try {
      totals[key] = bounded(
        BigInt(fineractMinor(textField(r, field), identity.digits)),
      );
    } catch (e) {
      if (
        e instanceof ApiError &&
        ['INVALID_FINERACT_AMOUNT', 'FINERACT_FRACTIONAL_MINOR_UNIT'].includes(
          e.code,
        )
      )
        throw new ApiError(422, 'SACCO_CASH_COUNT_PRECISION');
      throw e;
    }
  }
  totals['transactions'] = textField(
    object(r['cashierTransactions']),
    'totalFilteredRecords',
  );
  if (!/^(0|[1-9]\d{0,18})$/.test(totals['transactions']))
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  return {
    identity: { ...identity, start, end },
    totals,
    source: 'verified-native-cash-report-v1',
  };
}
export function cashCountAmounts(expected: string, counted: string) {
  const variance = bounded(BigInt(counted) - BigInt(expected));
  return { expected, counted, variance, balanced: variance === '0' };
}
export function sameCashEvidence(a: unknown, b: unknown) {
  const canonical = (v: unknown): string =>
    JSON.stringify(v, (_k, value: unknown) =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(
            Object.entries(value).sort(([a], [b]) => a.localeCompare(b)),
          )
        : value,
    );
  return (
    createHash('sha256').update(canonical(a)).digest('hex') ===
    createHash('sha256').update(canonical(b)).digest('hex')
  );
}
