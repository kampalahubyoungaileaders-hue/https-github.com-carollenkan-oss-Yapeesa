import { ApiError, object } from './backend.js';
type Read = (path: string) => Promise<unknown>;
const reference = (value: unknown): value is string =>
  typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value);
export async function tellerOfficeScope(
  read: Read,
  own: unknown,
  target: unknown,
) {
  if (!reference(own) || !reference(target))
    throw new ApiError(403, 'SACCO_BRANCH_REQUIRED');
  const a = object(await read(`offices/${own}`));
  const b = own === target ? a : object(await read(`offices/${target}`));
  const parent = a['hierarchy'],
    child = b['hierarchy'];
  if (
    a['id'] !== own ||
    b['id'] !== target ||
    typeof parent !== 'string' ||
    typeof child !== 'string' ||
    !/^\.(?:[1-9]\d*\.)*$/.test(parent) ||
    !/^\.(?:[1-9]\d*\.)*$/.test(child) ||
    !child.startsWith(parent)
  )
    throw new ApiError(403, 'PERMISSION_DENIED');
}
export async function cashierStaffScope(
  read: Read,
  office: unknown,
  staffId: unknown,
) {
  if (!reference(staffId)) throw new ApiError(400, 'INVALID_SACCO_REFERENCE');
  const staff = object(await read(`staff/${staffId}`));
  if (staff['id'] !== staffId)
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  await tellerOfficeScope(read, office, staff['officeId']);
}
export async function scopedTeller(
  read: Read,
  office: unknown,
  roles: string[],
  staffId: unknown,
  teller: string,
  cashier?: string,
) {
  if (
    !roles.some((r) => ['manager', 'teller'].includes(r)) ||
    !reference(teller) ||
    (cashier !== undefined && !reference(cashier))
  )
    throw new ApiError(403, 'PERMISSION_DENIED');
  const parent = object(await read(`tellers/${teller}`));
  if (parent['id'] !== teller)
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  await tellerOfficeScope(read, office, parent['officeId']);
  if (!cashier) return { teller: parent, cashier: null };
  // Pinned native findCashier ignores tellerId in the URL; bind the parent here.
  const row = object(await read(`tellers/${teller}/cashiers/${cashier}`));
  if (row['id'] !== cashier || row['tellerId'] !== teller)
    throw new ApiError(404, 'SACCO_CASHIER_NOT_AVAILABLE');
  if (
    !roles.includes('manager') &&
    (!reference(staffId) || row['staffId'] !== staffId)
  )
    throw new ApiError(403, 'SACCO_OWN_CASHIER_REQUIRED');
  return { teller: parent, cashier: row };
}
export function cashierSummaryScope(
  raw: unknown,
  teller: string,
  cashier: string,
) {
  const data = object(raw);
  if (data['tellerId'] !== teller || data['cashierId'] !== cashier)
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  for (const key of [
    'sumCashAllocation',
    'sumInwardCash',
    'sumOutwardCash',
    'sumCashSettlement',
    'netCash',
  ])
    if (
      typeof data[key] !== 'string' ||
      !/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(data[key] as string)
    )
      throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  return data;
}
