import { ApiError, textField } from './backend.js';
import { fineractMinor, type Fineract } from './fineract.js';
import {
  loanActions,
  loanCurrency,
  loanHash,
  nativeLoanId,
} from './lender-loan-native.js';
import { saccoOperations } from './sacco-catalog.js';
import {
  cashCustodyReport,
  readCashCustody,
  requireCashCustodyReport,
} from './sacco-cash-custody.js';
import { cashierCashReport, readCashierCash } from './sacco-cash-report.js';
import {
  observeDrawer,
  type DrawerObservation,
} from './sacco-drawer-snapshot.js';

type Request = Fineract['request'];
type RecordData = Record<string, unknown>;
type CashOperation = 'disburse' | 'repay';
type CashDrawer = Extract<DrawerObservation, { status: 'observed' }>;
type Staff = {
  office: string;
  staffId: string;
  userId: string;
  currency: string;
  timeZone: string;
  permissions: string[];
};

export function canHandleLenderCash(permissions: string[]) {
  return [
    // The pinned native version lacks a distinct READ_TELLER permission.
    // The gateway scopes the assignment to the linked employee and office.
    'READ_REPORT',
    `READ_${cashierCashReport.name}`,
    `READ_${cashCustodyReport.name}`,
  ].every((permission) => permissions.includes(permission));
}

function minor(value: string, digits: number) {
  return BigInt(fineractMinor(value, digits));
}

export function currentBusinessDay(timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts();
  return ['year', 'month', 'day']
    .map((key) => parts.find(({ type }) => key === type)?.value)
    .join('-');
}

export function cashLoanAmount(
  kind: CashOperation,
  body: RecordData,
  loan: RecordData,
  currency: string,
) {
  const digits = loanCurrency(loan, currency);
  if (kind === 'repay') return textField(body, 'transactionAmount');
  const amount = textField(loan, 'approvedPrincipal');
  if (
    minor(amount, digits) <= 0n ||
    minor(textField(loan, 'netDisbursalAmount'), digits) !==
      minor(amount, digits)
  )
    throw new ApiError(409, 'LENDER_CASH_DISBURSEMENT_NET_CHANGED');
  return amount;
}

export async function prepareLoanCash(
  read: Request,
  staff: Staff,
  kind: CashOperation,
  body: RecordData,
  loan: RecordData,
  original?: RecordData,
) {
  if (!canHandleLenderCash(staff.permissions))
    throw new ApiError(409, 'LENDER_CASH_REPORTS_REQUIRED');
  const day = textField(
    body,
    kind === 'disburse' ? 'actualDisbursementDate' : 'transactionDate',
  );
  if (day !== currentBusinessDay(staff.timeZone))
    throw new ApiError(409, 'LENDER_CASH_CURRENT_DAY_REQUIRED');

  const operation = saccoOperations.find((item) => item.id === `loan.${kind}`)!;
  const nativeRead = (path: string) => read('GET', path);
  const drawerFor = (employee: string) =>
    observeDrawer(
      nativeRead,
      {
        officeId: staff.office,
        staffId: employee,
      },
      operation,
      body,
    );
  const own = await drawerFor(staff.staffId);
  if (own?.status !== 'observed')
    throw new ApiError(409, 'LENDER_CASH_DRAWER_REQUIRED');
  const maker = original
    ? await drawerFor(nativeLoanId(original['staff']))
    : own;
  if (
    maker?.status !== 'observed' ||
    (original &&
      (loanHash(maker) !== loanHash(original) || maker.cashier === own.cashier))
  )
    throw new ApiError(409, 'LENDER_CASH_DRAWER_CHANGED');
  await requireCashCustodyReport(read, staff.permissions);
  const amount = cashLoanAmount(kind, body, loan, staff.currency);
  const digits = loanCurrency(loan, staff.currency);
  // The native engine checks cash at submission and again as the approving
  // cashier. The original maker remains the physical custody reference.
  for (const drawer of maker.cashier === own.cashier ? [maker] : [maker, own]) {
    const report = await readCashierCash(
      nativeRead,
      staff.permissions,
      drawer.teller,
      drawer.cashier,
      staff.currency,
      '0',
    );
    if (
      kind === 'disburse' &&
      minor(report.netCash!, digits) < minor(amount, digits)
    )
      throw new ApiError(409, 'LENDER_CASH_INSUFFICIENT');
  }
  return { drawer: maker, amount, digits };
}

export async function confirmLoanCash(
  read: Request,
  staff: Staff,
  cash: { drawer: CashDrawer; amount: string; digits: number },
  kind: CashOperation,
  loan: string,
  command: string,
  maker: string,
  transaction: string,
) {
  const evidence = await readCashCustody(
    read,
    staff.permissions,
    'loan',
    transaction,
    cash.drawer.cashier,
  );
  if (
    !evidence.belongs_to_drawer ||
    evidence.drawer_staff !== cash.drawer.staff ||
    evidence.assignment_start !== cash.drawer.start ||
    evidence.assignment_end !== cash.drawer.end ||
    evidence.day !== cash.drawer.day ||
    evidence.currency !== staff.currency ||
    evidence.account !== loan ||
    evidence.audit !== command ||
    evidence.maker !== maker ||
    evidence.checker !== staff.userId ||
    evidence.action !== loanActions[kind].audit ||
    minor(evidence.amount, cash.digits) !== minor(cash.amount, cash.digits)
  )
    throw new ApiError(409, 'LENDER_CASH_CUSTODY_UNVERIFIED');
  return { transaction, hash: evidence.evidence_hash };
}
