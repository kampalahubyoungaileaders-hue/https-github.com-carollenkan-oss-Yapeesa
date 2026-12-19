import { ApiError, textField } from './backend.js';
import { fineractMinor, type Fineract } from './fineract.js';
import { loanCurrency, loanHash, nativeLoanId } from './lender-loan-native.js';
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

function currentBusinessDay(timeZone: string) {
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

export async function prepareLoanCash(
  read: Request,
  staff: Staff,
  body: RecordData,
  loan: RecordData,
  original?: RecordData,
) {
  if (!canHandleLenderCash(staff.permissions))
    throw new ApiError(409, 'LENDER_CASH_REPORTS_REQUIRED');
  const day = textField(body, 'transactionDate');
  if (day !== currentBusinessDay(staff.timeZone))
    throw new ApiError(409, 'LENDER_CASH_CURRENT_DAY_REQUIRED');

  const operation = saccoOperations.find((item) => item.id === 'loan.repay')!;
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
  const amount = textField(body, 'transactionAmount');
  const digits = loanCurrency(loan, staff.currency);
  // Verify the same-day balance report and assignment before using a drawer.
  for (const drawer of maker.cashier === own.cashier ? [maker] : [maker, own]) {
    await readCashierCash(
      nativeRead,
      staff.permissions,
      drawer.teller,
      drawer.cashier,
      staff.currency,
      '0',
    );
  }
  return { drawer: maker, amount, digits };
}

export async function confirmLoanCash(
  read: Request,
  staff: Staff,
  cash: { drawer: CashDrawer; amount: string; digits: number },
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
    evidence.action !== 'REPAYMENT' ||
    minor(evidence.amount, cash.digits) !== minor(cash.amount, cash.digits)
  )
    throw new ApiError(409, 'LENDER_CASH_CUSTODY_UNVERIFIED');
  return { transaction, hash: evidence.evidence_hash };
}
