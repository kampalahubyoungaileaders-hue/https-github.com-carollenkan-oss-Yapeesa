import { createHash } from 'node:crypto';
import { ApiError, object, textField } from './backend.js';
import { fineractJson, fineractMinor, type Fineract } from './fineract.js';
import { canonical } from './sacco-admission.js';
import { saccoOperations, saccoPayload } from './sacco-catalog.js';

export const loanActions = {
  apply: { permission: 'CREATE_LOAN', audit: 'CREATE' },
  approve: { permission: 'APPROVE_LOAN', audit: 'APPROVE' },
  disburse: { permission: 'DISBURSE_LOAN', audit: 'DISBURSE' },
  reschedule: { permission: 'CREATE_RESCHEDULELOAN', audit: 'CREATE' },
  correct: { permission: 'ADJUST_LOAN', audit: 'ADJUST' },
  repay: { permission: 'REPAYMENT_LOAN', audit: 'REPAYMENT' },
  writeoff: { permission: 'WRITEOFF_LOAN', audit: 'WRITEOFF' },
} as const;
export type LoanAction = keyof typeof loanActions;
export type LoanInput = {
  request_id: string;
  link: string;
  operation: LoanAction;
  date: string;
  amount?: string;
  product?: string;
  payment?: string;
  disbursement_date?: string;
  reason?: string;
  transaction?: string;
  installment_date?: string;
  new_due_date?: string;
  reason_code?: string;
};
type Request = Fineract['request'];
export function lenderRecords(value: unknown) {
  if (!Array.isArray(value))
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  return value.map(object);
}
export function nativeLoanId(value: unknown) {
  if (typeof value !== 'string' || !/^[1-9]\d{0,18}$/.test(value))
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  return value;
}
export const loanHash = (value: unknown) =>
  createHash('sha256').update(canonical(value)).digest('hex');

export function loanExternalId(id: string) {
  return `YPL-${id.toLowerCase()}`;
}

export async function requireLoanChecker(
  request: Request,
  operation: LoanAction,
) {
  const config = object(await request('GET', 'configurations'));
  if (
    !lenderRecords(config['globalConfiguration']).some(
      (entry) => entry['name'] === 'maker-checker' && entry['enabled'] === true,
    ) ||
    !lenderRecords(
      await request('GET', 'permissions?makerCheckerable=true'),
    ).some(
      (entry) =>
        entry['code'] === loanActions[operation].permission &&
        entry['selected'] === true,
    )
  )
    throw new ApiError(409, 'FINERACT_APPROVAL_CONTROLS_REQUIRED');
}

export function loanCurrency(row: Record<string, unknown>, currency: string) {
  const native = object(row['currency']);
  const digits = Number(native['decimalPlaces']);
  if (
    native['code'] !== currency ||
    !/^[0-6]$/.test(String(native['decimalPlaces']))
  )
    throw new ApiError(409, 'LENDER_LOAN_CURRENCY_CHANGED');
  return digits;
}

export function lenderSchedule(
  loan: Record<string, unknown>,
  currency: string,
) {
  const schedule = loan['repaymentSchedule'];
  if (schedule == null) return [];
  const digits = loanCurrency(loan, currency);
  const seen = new Set<string>();
  return lenderRecords(object(schedule)['periods']).flatMap((row) => {
    if (row['period'] == null || row['period'] === '0') return [];
    const installment = nativeLoanId(row['period']);
    const parts = row['dueDate'];
    if (
      seen.has(installment) ||
      !Array.isArray(parts) ||
      parts.length !== 3 ||
      !parts.every((part) => typeof part === 'string' && /^\d{1,4}$/.test(part))
    )
      throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
    const due = parts
      .map((part, index) => part.padStart(index === 0 ? 4 : 2, '0'))
      .join('-');
    const parsed = new Date(`${due}T00:00:00Z`);
    const outstanding = textField(row, 'totalOutstandingForPeriod');
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(due) ||
      !Number.isFinite(parsed.getTime()) ||
      parsed.toISOString().slice(0, 10) !== due ||
      BigInt(fineractMinor(outstanding, digits)) < 0n
    )
      throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
    seen.add(installment);
    return [{ installment, due_on: due, outstanding }];
  });
}

function positiveAmount(value: string, digits: number) {
  if (
    !/^(?:0|[1-9]\d{0,18})(?:\.\d{1,6})?$/.test(value) ||
    (value.split('.')[1]?.length ?? 0) > digits ||
    BigInt(fineractMinor(value, digits)) <= 0n
  )
    throw new ApiError(400, 'INVALID_LENDER_LOAN_AMOUNT');
}

// Fineract records the proposed amount and reason together in the checked command.
const writeoffNote = /^Outstanding ([A-Z]{3}) (\d+(?:\.\d+)?): (.+)$/u;
export function writeoffDetails(body: Record<string, unknown>) {
  const note = writeoffNote.exec(String(body['note'] ?? ''));
  return note
    ? { currency: note[1]!, amount: note[2]!, reason: note[3]! }
    : null;
}

export function requireWriteoffBalance(
  body: Record<string, unknown>,
  loan: Record<string, unknown>,
  currency: string,
) {
  const proposal = writeoffDetails(body);
  const outstanding = textField(object(loan['summary']), 'totalOutstanding');
  const digits = loanCurrency(loan, currency);
  if (
    !proposal ||
    proposal.currency !== currency ||
    BigInt(fineractMinor(proposal.amount, digits)) <= 0n ||
    fineractMinor(proposal.amount, digits) !==
      fineractMinor(outstanding, digits)
  )
    throw new ApiError(409, 'LENDER_LOAN_REVIEW_CHANGED');
  return proposal;
}

export function lenderLoanPayload(
  input: LoanInput,
  client: string,
  currency: string,
  product?: Record<string, unknown>,
  loan?: Record<string, unknown>,
) {
  if (input.operation === 'reschedule') {
    const reason = input.reason?.trim();
    if (
      !loan ||
      !reason ||
      reason.length > 200 ||
      input.amount ||
      input.product ||
      input.payment ||
      input.transaction ||
      input.disbursement_date ||
      !input.installment_date ||
      !input.new_due_date ||
      !input.reason_code
    )
      throw new ApiError(400, 'INVALID_LENDER_LOAN_INPUT');
    return saccoPayload(
      saccoOperations.find((item) => item.id === 'loan.reschedule.request')!,
      {
        loanId: loan['id'],
        submittedOnDate: input.date,
        rescheduleFromDate: input.installment_date,
        adjustedDueDate: input.new_due_date,
        rescheduleReasonId: input.reason_code,
        rescheduleReasonComment: reason,
      },
    );
  }
  if (
    input.installment_date !== undefined ||
    input.new_due_date !== undefined ||
    input.reason_code !== undefined
  )
    throw new ApiError(400, 'INVALID_LENDER_LOAN_INPUT');
  if (input.operation === 'correct') {
    const reason = input.reason?.trim();
    if (
      !loan ||
      !input.amount ||
      !input.payment ||
      !input.transaction ||
      input.product ||
      input.disbursement_date ||
      !reason ||
      reason.length > 200 ||
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(reason)
    )
      throw new ApiError(400, 'INVALID_LENDER_LOAN_INPUT');
    positiveAmount(input.amount, loanCurrency(loan, currency));
    return saccoPayload(
      saccoOperations.find((item) => item.id === 'loan.repay')!,
      {
        transactionDate: input.date,
        transactionAmount: input.amount,
        paymentTypeId: input.payment,
        note: `Repayment ${nativeLoanId(input.transaction)}: ${reason}`,
      },
    );
  }
  if (input.transaction !== undefined)
    throw new ApiError(400, 'INVALID_LENDER_LOAN_INPUT');
  const operation = saccoOperations.find(
    (item) => item.id === `loan.${input.operation}`,
  )!;
  if (input.operation !== 'writeoff' && input.reason !== undefined)
    throw new ApiError(400, 'INVALID_LENDER_LOAN_INPUT');
  if (input.operation === 'apply' && product) {
    if (
      !input.amount ||
      !input.product ||
      !input.disbursement_date ||
      input.payment
    )
      throw new ApiError(400, 'INVALID_LENDER_LOAN_INPUT');
    if (
      product['id'] !== input.product ||
      product['multiDisburseLoan'] === true ||
      product['isMultiDisburseLoan'] === true
    )
      throw new ApiError(409, 'LENDER_LOAN_PRODUCT_UNAVAILABLE');
    positiveAmount(input.amount, loanCurrency(product, currency));
    const repayments = textField(product, 'numberOfRepayments');
    const every = textField(product, 'repaymentEvery');
    if (!/^[1-9]\d{0,3}$/.test(repayments) || !/^[1-9]\d{0,3}$/.test(every))
      throw new ApiError(409, 'LENDER_LOAN_PRODUCT_UNAVAILABLE');
    const period = textField(object(product['repaymentFrequencyType']), 'id');
    return saccoPayload(operation, {
      clientId: client,
      productId: input.product,
      principal: input.amount,
      loanTermFrequency: String(Number(repayments) * Number(every)),
      numberOfRepayments: repayments,
      repaymentEvery: every,
      loanTermFrequencyType: period,
      repaymentFrequencyType: period,
      interestRatePerPeriod: textField(product, 'interestRatePerPeriod'),
      amortizationType: textField(object(product['amortizationType']), 'id'),
      interestType: textField(object(product['interestType']), 'id'),
      interestCalculationPeriodType: textField(
        object(product['interestCalculationPeriodType']),
        'id',
      ),
      transactionProcessingStrategyCode: textField(
        product,
        'transactionProcessingStrategyCode',
      ),
      expectedDisbursementDate: input.disbursement_date,
      submittedOnDate: input.date,
      externalId: loanExternalId(input.request_id),
    });
  }
  if (
    !loan ||
    input.product ||
    input.disbursement_date ||
    (!['repay', 'writeoff'].includes(input.operation) && input.amount) ||
    (['approve', 'writeoff'].includes(input.operation) && input.payment)
  )
    throw new ApiError(400, 'INVALID_LENDER_LOAN_INPUT');
  if (input.operation === 'approve')
    return saccoPayload(operation, { approvedOnDate: input.date });
  if (input.operation === 'writeoff') {
    const reason = input.reason?.trim();
    if (
      !reason ||
      reason.length > 200 ||
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(reason)
    )
      throw new ApiError(400, 'INVALID_LENDER_WRITEOFF_REASON');
    if (!input.amount) throw new ApiError(400, 'INVALID_LENDER_LOAN_AMOUNT');
    const body = saccoPayload(operation, {
      transactionDate: input.date,
      note: `Outstanding ${currency} ${input.amount}: ${reason}`,
    });
    requireWriteoffBalance(body, loan, currency);
    return body;
  }
  if (!input.payment) throw new ApiError(400, 'LENDER_PAYMENT_METHOD_REQUIRED');
  if (input.operation === 'disburse')
    return saccoPayload(operation, {
      actualDisbursementDate: input.date,
      paymentTypeId: input.payment,
    });
  if (!input.amount) throw new ApiError(400, 'INVALID_LENDER_LOAN_AMOUNT');
  positiveAmount(input.amount, loanCurrency(loan, currency));
  return saccoPayload(operation, {
    transactionDate: input.date,
    transactionAmount: input.amount,
    paymentTypeId: input.payment,
  });
}

export function correctionDetails(body: Record<string, unknown>) {
  const note = /^Repayment ([1-9]\d{0,18}): (.+)$/u.exec(
    String(body['note'] ?? ''),
  );
  return note ? { transaction: note[1]!, reason: note[2]! } : null;
}

export function lenderLoanPath(
  operation: LoanAction,
  loan?: string,
  transaction?: string,
) {
  if (operation === 'apply') return 'loans';
  if (operation === 'reschedule') return 'rescheduleloans';
  const id = nativeLoanId(loan);
  if (operation === 'correct')
    return `loans/${id}/transactions/${nativeLoanId(transaction)}`;
  if (operation === 'repay' || operation === 'writeoff')
    return `loans/${id}/transactions?command=${operation === 'repay' ? 'repayment' : 'writeoff'}`;
  return `loans/${id}?command=${operation}`;
}

export function verifyLoanAudit(
  operation: LoanAction,
  row: Record<string, unknown> | undefined,
  digest: string,
  application: string,
  loan?: string,
) {
  if (
    !row ||
    row['entityName'] !== 'LOAN' ||
    row['actionName'] !== loanActions[operation].audit ||
    typeof row['commandAsJson'] !== 'string'
  )
    return null;
  const body = object(fineractJson(row['commandAsJson']));
  if (loanHash(body) !== digest) return null;
  if (operation === 'apply')
    return body['externalId'] === loanExternalId(application) ? body : null;
  if (operation === 'correct')
    return loan &&
      row['loanId'] === loan &&
      row['resourceId'] != null &&
      correctionDetails(body)?.transaction === row['resourceId']
      ? body
      : null;
  const target =
    row['loanId'] ??
    (['repay', 'writeoff'].includes(operation) ? null : row['resourceId']);
  // Fineract versions may omit the loan column in checker summaries. The
  // receipt binds the command ID and the gateway re-reads the scoped loan.
  return target == null || target === loan ? body : null;
}

export function requireLoanStage(
  operation: LoanAction,
  loan: Record<string, unknown>,
) {
  const status = object(loan['status']);
  const stage = {
    apply: 'pendingApproval',
    approve: 'pendingApproval',
    disburse: 'waitingForDisbursal',
    repay: 'active',
    correct: 'active',
    reschedule: 'active',
    writeoff: 'active',
  }[operation];
  if (status[stage] !== true)
    throw new ApiError(409, 'LENDER_LOAN_STATE_CHANGED');
}
