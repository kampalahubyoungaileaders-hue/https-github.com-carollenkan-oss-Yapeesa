import { ApiError, object } from './backend.js';
import { tellerOfficeScope } from './sacco-teller.js';

type Read = (path: string) => Promise<unknown>;

function nativeId(value: unknown): string {
  if (typeof value !== 'string' || !/^[1-9]\d{0,18}$/.test(value))
    throw new ApiError(400, 'INVALID_SACCO_REFERENCE');
  return value;
}

export async function scopedRescheduleLoan(
  read: Read,
  office: unknown,
  value: unknown,
) {
  const loanId = nativeId(value);
  const loan = object(
    await read(`loans/${loanId}?associations=repaymentSchedule`),
  );
  if (loan['id'] !== loanId)
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  const clientId = nativeId(loan['clientId']);
  const client = object(await read(`clients/${clientId}`));
  if (client['id'] !== clientId)
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  await tellerOfficeScope(read, office, client['officeId']);
  return loan;
}

async function eligibleLoan(read: Read, office: unknown, loanId: unknown) {
  const loan = await scopedRescheduleLoan(read, office, loanId);
  const product = object(
    await read(`loanproducts/${nativeId(loan['loanProductId'])}`),
  );
  if (
    object(loan['status'])['active'] !== true ||
    object(product['accountingRule'])['id'] !== '2' ||
    product['isInterestRecalculationEnabled'] !== false ||
    product['multiDisburseLoan'] !== false
  )
    throw new ApiError(409, 'SACCO_RESCHEDULE_PRODUCT_NOT_SUPPORTED');
  return loan;
}

export async function scopedRescheduleRequest(
  read: Read,
  office: unknown,
  request: unknown,
) {
  const requestId = nativeId(request);
  const detail = object(await read(`rescheduleloans/${requestId}`));
  if (detail['id'] !== requestId)
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  await scopedRescheduleLoan(read, office, detail['loanId']);
  return detail;
}

export async function verifyReschedule(
  read: Read,
  office: unknown,
  operation: string,
  body: Record<string, unknown>,
  request: unknown,
) {
  if (operation === 'loan.reschedule.request') {
    const loan = await eligibleLoan(read, office, body['loanId']);
    const periods = object(loan['repaymentSchedule'])['periods'];
    const due =
      Array.isArray(periods) &&
      periods.map(object).some((period) => {
        const date = period['dueDate'];
        return (
          Array.isArray(date) &&
          date.length === 3 &&
          date.map((part) => String(part).padStart(2, '0')).join('-') ===
            body['rescheduleFromDate'] &&
          typeof period['totalOutstandingForPeriod'] === 'string' &&
          /^(?:[1-9]\d*(?:\.\d+)?|0\.\d*[1-9]\d*)$/.test(
            period['totalOutstandingForPeriod'],
          )
        );
      });
    if (!due) throw new ApiError(409, 'SACCO_RESCHEDULE_INSTALLMENT_REQUIRED');
    return;
  }
  if (operation === 'loan.reschedule.approve') {
    const detail = await scopedRescheduleRequest(read, office, request);
    if (detail['recalculateInterest'] !== false)
      throw new ApiError(409, 'SACCO_RESCHEDULE_PRODUCT_NOT_SUPPORTED');
    await eligibleLoan(read, office, detail['loanId']);
  }
}
