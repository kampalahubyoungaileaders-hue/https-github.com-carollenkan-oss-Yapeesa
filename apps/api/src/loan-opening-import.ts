import { createHash } from 'node:crypto';
import { fineractMinor } from './fineract.js';
import type { Fineract } from './fineract.js';
import type { LoanMigrationJournal } from './loan-migration-journal.js';

type Row = Record<string, unknown>;
type Engine = Pick<Fineract, 'tenant' | 'request'>;
const reference = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

function record(value: unknown): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Missing loan migration record');
  return value as Row;
}
function field(value: unknown, pattern: RegExp, label: string) {
  if (typeof value !== 'string' || !pattern.test(value))
    throw new Error(`Invalid loan migration ${label}`);
  return value;
}
function id(value: unknown) {
  return field(value, /^[1-9]\d{0,17}$/, 'native ID');
}
function day(value: unknown) {
  const text = field(value, /^\d{4}-\d{2}-\d{2}$/, 'date');
  const date = new Date(`${text}T00:00:00Z`);
  if (
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 10) !== text
  )
    throw new Error('Invalid loan migration date');
  return text;
}
function digest(value: unknown, encoding: 'hex' | 'base64url') {
  return createHash('sha256').update(JSON.stringify(value)).digest(encoding);
}
function nativeDay(value: unknown) {
  if (!Array.isArray(value) || value.length !== 3)
    throw new Error('Missing native loan date');
  return day(value.map((part) => String(part).padStart(2, '0')).join('-'));
}
function minor(value: unknown, digits: number) {
  if (typeof value !== 'string') throw new Error('Missing native loan amount');
  return fineractMinor(value, digits);
}
function entries(value: unknown, min: number, max: number, label: string) {
  if (!Array.isArray(value) || value.length < min || value.length > max)
    throw new Error(`Invalid loan migration ${label} count`);
  return value.map(record);
}

export function prepareLoanOpening(input: unknown) {
  const data = record(input);
  const tenant = field(data.tenant, /^[a-z][a-z0-9_-]{0,62}$/, 'tenant');
  const namespace = field(data.namespace, reference, 'namespace');
  const officeId = id(data.officeId);
  const productId = id(data.productId);
  const bridgeId = id(data.bridgeId);
  const portfolioId = id(data.portfolioId);
  if (bridgeId === portfolioId)
    throw new Error('Loan bridge and portfolio must be distinct');
  const currency = field(data.currency, /^[A-Z]{3}$/, 'currency');
  const cutoff = day(data.cutoff);
  const digits = data.digits;
  if (
    typeof digits !== 'number' ||
    !Number.isInteger(digits) ||
    digits < 0 ||
    digits > 6
  )
    throw new Error('Invalid loan migration precision');
  const amount = (value: unknown) =>
    fineractMinor(
      field(value, /^(?:0|[1-9]\d{0,12})(?:\.\d{1,6})?$/, 'amount'),
      digits,
    );
  const config = data.interest == null ? null : record(data.interest);
  const method = config?.method;
  if (method !== undefined && method !== 'flat' && method !== 'declining')
    throw new Error('Invalid loan migration interest method');
  const interest = config
    ? {
        rate: fineractMinor(
          field(
            config.rate,
            /^(?:0|[1-9]\d{0,4})(?:\.\d{1,6})?$/,
            'interest rate',
          ),
          6,
        ),
        ...(method === 'declining' ? { method } : {}),
        incomeAccountId: id(config.incomeAccountId),
        expectedOutstandingMinor: field(
          config.expectedOutstandingMinor,
          /^(?:0|[1-9]\d{0,21})$/,
          'outstanding interest control',
        ),
      }
    : undefined;
  if (
    interest &&
    (interest.rate === '0' ||
      [bridgeId, portfolioId].includes(interest.incomeAccountId))
  )
    throw new Error(
      'Interest-bearing loan migration requires a positive rate and distinct income account',
    );
  const feeConfig = data.fee == null ? null : record(data.fee);
  const fee = feeConfig
    ? {
        chargeId: id(feeConfig.chargeId),
        incomeAccountId: id(feeConfig.incomeAccountId),
        amount: amount(feeConfig.amount),
        expectedOutstandingMinor: field(
          feeConfig.expectedOutstandingMinor,
          /^(?:0|[1-9]\d{0,21})$/,
          'outstanding fee control',
        ),
      }
    : undefined;
  if (
    fee &&
    (interest ||
      fee.amount === '0' ||
      [bridgeId, portfolioId].includes(fee.incomeAccountId))
  )
    throw new Error(
      'Scheduled fee migration requires a principal-only product with a separate fee income account',
    );
  function feeAmount(value: unknown) {
    if (fee) return amount(value);
    if (value !== undefined)
      throw new Error('Loan fee fields require reviewed fee terms');
    return '0';
  }
  function interestAmount(value: unknown) {
    if (interest) return amount(value);
    if (value !== undefined)
      throw new Error('Loan interest fields require reviewed interest terms');
    return '0';
  }
  const seen = new Set<string>();
  const rows = entries(data.rows, 1, 100, 'account')
    .map((row) => {
      const sourceRef = field(row.sourceRef, reference, 'source reference');
      if (seen.has(sourceRef))
        throw new Error('Duplicate loan migration reference');
      seen.add(sourceRef);
      const clientId = id(row.clientId);
      const disbursedOn = day(row.disbursedOn);
      if (disbursedOn > cutoff)
        throw new Error('Loan originated after the reviewed cutoff');
      const principal = amount(row.principal);
      const outstanding = amount(row.outstanding);
      const interestOutstanding = interestAmount(row.interestOutstanding);
      const feeDueOn = fee ? day(row.feeDueOn) : undefined;
      const feeOutstanding = feeAmount(row.feeOutstanding);
      if (feeDueOn && feeDueOn <= disbursedOn)
        throw new Error('Scheduled loan fee must fall after disbursement');
      let lastDate = disbursedOn;
      const payments = entries(row.payments, 0, 120, 'repayment').map(
        (item) => {
          const date = day(item.date);
          const paid = amount(item.amount);
          const interestPaid = interestAmount(item.interestPaid);
          const feePaid = feeAmount(item.feePaid);
          if (
            date < lastDate ||
            date > cutoff ||
            paid === '0' ||
            BigInt(interestPaid) + BigInt(feePaid) > BigInt(paid)
          )
            throw new Error(
              'Loan repayments must be positive, dated and in source order',
            );
          lastDate = date;
          return {
            date,
            paid,
            ...(interest ? { interestPaid } : {}),
            ...(fee ? { feePaid } : {}),
          };
        },
      );
      lastDate = disbursedOn;
      const schedule = entries(row.schedule, 1, 120, 'instalment').map(
        (item) => {
          const dueOn = day(item.dueOn);
          const due = amount(item.due);
          const remaining = amount(item.outstanding);
          const interestDue = interestAmount(item.interestDue);
          const interestRemaining = interestAmount(item.interestOutstanding);
          const feeDue = feeAmount(item.feeDue);
          const feeRemaining = feeAmount(item.feeOutstanding);
          if (
            dueOn <= lastDate ||
            due === '0' ||
            BigInt(remaining) > BigInt(due) ||
            BigInt(interestRemaining) > BigInt(interestDue) ||
            BigInt(feeRemaining) > BigInt(feeDue)
          )
            throw new Error(
              'Loan instalment dates or balances are inconsistent',
            );
          lastDate = dueOn;
          return {
            dueOn,
            due,
            outstanding: remaining,
            ...(interest
              ? { interestDue, interestOutstanding: interestRemaining }
              : {}),
            ...(fee ? { feeDue, feeOutstanding: feeRemaining } : {}),
          };
        },
      );
      const dueTotal = schedule.reduce(
        (sum, item) => sum + BigInt(item.due),
        0n,
      );
      const remainingTotal = schedule.reduce(
        (sum, item) => sum + BigInt(item.outstanding),
        0n,
      );
      const paidTotal = payments.reduce(
        (sum, item) =>
          sum +
          BigInt(item.paid) -
          BigInt(item.interestPaid ?? '0') -
          BigInt(item.feePaid ?? '0'),
        0n,
      );
      if (
        outstanding === '0' ||
        dueTotal !== BigInt(principal) ||
        remainingTotal !== BigInt(outstanding) ||
        dueTotal - paidTotal !== remainingTotal
      )
        throw new Error(
          'Loan principal, repayments and source schedule do not reconcile',
        );
      const interestDueTotal = schedule.reduce(
        (sum, item) => sum + BigInt(item.interestDue ?? '0'),
        0n,
      );
      const interestRemainingTotal = schedule.reduce(
        (sum, item) => sum + BigInt(item.interestOutstanding ?? '0'),
        0n,
      );
      const interestPaidTotal = payments.reduce(
        (sum, item) => sum + BigInt(item.interestPaid ?? '0'),
        0n,
      );
      if (
        interestDueTotal - interestPaidTotal !== interestRemainingTotal ||
        interestRemainingTotal !== BigInt(interestOutstanding)
      )
        throw new Error(
          'Source loan interest due, payments and outstanding do not reconcile',
        );
      if (fee) {
        const charged = schedule.filter((item) => item.feeDue !== '0');
        const totalPaid = payments.reduce(
          (sum, item) => sum + BigInt(item.feePaid ?? '0'),
          0n,
        );
        if (
          charged.length !== 1 ||
          charged[0]?.dueOn !== feeDueOn ||
          charged[0]?.feeDue !== fee.amount ||
          charged[0]?.feeOutstanding !== feeOutstanding ||
          BigInt(fee.amount) - totalPaid !== BigInt(feeOutstanding)
        )
          throw new Error(
            'Source scheduled fee, payments and outstanding do not reconcile',
          );
      }
      return {
        sourceRef,
        clientId,
        disbursedOn,
        principal,
        outstanding,
        ...(interest ? { interestOutstanding } : {}),
        ...(fee ? { feeDueOn, feeOutstanding } : {}),
        payments,
        schedule,
        externalId: `YPL-${digest([namespace, sourceRef], 'base64url')}`,
      };
    })
    .sort((a, b) => (a.sourceRef < b.sourceRef ? -1 : 1));
  const total = rows
    .reduce((sum, row) => sum + BigInt(row.outstanding), 0n)
    .toString();
  if (data.expectedOutstandingMinor !== total)
    throw new Error(
      'Loan book differs from the reviewed outstanding principal total',
    );
  const totalInterest = rows
    .reduce((sum, row) => sum + BigInt(row.interestOutstanding ?? '0'), 0n)
    .toString();
  if (interest && interest.expectedOutstandingMinor !== totalInterest)
    throw new Error(
      'Loan book differs from the reviewed outstanding interest total',
    );
  const totalFee = rows
    .reduce((sum, row) => sum + BigInt(row.feeOutstanding ?? '0'), 0n)
    .toString();
  if (fee && fee.expectedOutstandingMinor !== totalFee)
    throw new Error(
      'Loan book differs from the reviewed outstanding fee total',
    );
  const reviewed = {
    tenant,
    namespace,
    officeId,
    productId,
    bridgeId,
    portfolioId,
    currency,
    cutoff,
    digits,
    total,
    rows,
    ...(interest ? { interest } : {}),
    ...(fee ? { fee } : {}),
  };
  const bridgeMinor = rows
    .reduce(
      (sum, row) =>
        sum +
        BigInt(row.principal) -
        row.payments.reduce((paid, item) => paid + BigInt(item.paid), 0n),
      0n,
    )
    .toString();
  return {
    ...reviewed,
    bridgeMinor,
    fingerprint: digest(['yapesa-loan-opening-v1', reviewed], 'hex'),
  };
}

type Plan = ReturnType<typeof prepareLoanOpening>;

function verifySchedule(
  plan: Plan,
  row: Plan['rows'][number],
  response: Row,
  final: boolean,
) {
  const instalments = entries(response.periods, 1, 121, 'native period').filter(
    (period) =>
      typeof period.period === 'string' && /^[1-9]\d*$/.test(period.period),
  );
  if (
    instalments.length !== row.schedule.length ||
    instalments.some((period, index) => {
      const expected = row.schedule[index];
      return (
        !expected ||
        period.period !== String(index + 1) ||
        nativeDay(period.dueDate) !== expected.dueOn ||
        minor(period.principalDue, plan.digits) !== expected.due ||
        (plan.interest &&
          minor(period.interestDue, plan.digits) !== expected.interestDue) ||
        (plan.fee &&
          minor(period.feeChargesDue ?? '0', plan.digits) !==
            expected.feeDue) ||
        (final &&
          plan.fee &&
          minor(period.feeChargesOutstanding ?? '0', plan.digits) !==
            expected.feeOutstanding) ||
        (final &&
          minor(period.principalOutstanding, plan.digits) !==
            expected.outstanding) ||
        (final &&
          plan.interest &&
          minor(period.interestOutstanding, plan.digits) !==
            expected.interestOutstanding)
      );
    })
  )
    throw new Error(
      'Native loan instalments differ from the reviewed source schedule',
    );
}

async function verifyTransactions(
  plan: Plan,
  row: Plan['rows'][number],
  raw: unknown,
  acknowledgedRepayments: number,
  read: (path: string) => Promise<Row>,
) {
  const transactions = entries(raw, 1, 122, 'native transaction').sort(
    (a, b) => (BigInt(id(a.id)) < BigInt(id(b.id)) ? -1 : 1),
  );
  // The pinned native service can create a bookkeeping-only accrual record
  // at disbursement for a cash loan (FINERACT-2305). It is never a repayment.
  const accruals = transactions.filter(
    (transaction) => record(transaction.type).accrual === true,
  );
  const accrual = accruals[0];
  if (accrual) {
    const interestDue = row.schedule
      .reduce((sum, period) => sum + BigInt(period.interestDue ?? '0'), 0n)
      .toString();
    if (
      (!plan.interest && !plan.fee) ||
      accruals.length !== 1 ||
      (interestDue === '0' && !plan.fee) ||
      nativeDay(accrual.date) !== row.disbursedOn ||
      accrual.manuallyReversed !== false ||
      BigInt(minor(accrual.amount, plan.digits)) !==
        BigInt(interestDue) + BigInt(plan.fee?.amount ?? '0') ||
      minor(accrual.interestPortion ?? '0', plan.digits) !== interestDue ||
      minor(accrual.feeChargesPortion ?? '0', plan.digits) !==
        (plan.fee?.amount ?? '0') ||
      [accrual.principalPortion, accrual.penaltyChargesPortion].some(
        (value) => minor(value ?? '0', plan.digits) !== '0',
      )
    )
      throw new Error('Unexpected native cash-loan accrual record');
    const journal = await read(
      `journalentries?transactionId=L${id(accrual.id)}&limit=1&offset=0`,
    );
    if (
      journal.totalFilteredRecords !== '0' ||
      !Array.isArray(journal.pageItems) ||
      journal.pageItems.length
    )
      throw new Error('Unexpected ledger entries for native cash-loan accrual');
  }
  const [disbursement, ...repayments] = transactions.filter(
    (transaction) => transaction !== accrual,
  );
  if (
    !disbursement ||
    record(disbursement.type).disbursement !== true ||
    nativeDay(disbursement.date) !== row.disbursedOn ||
    minor(disbursement.amount, plan.digits) !== row.principal ||
    disbursement.manuallyReversed !== false ||
    repayments.length !== acknowledgedRepayments ||
    repayments.some((payment, index) => {
      const expected = row.payments[index];
      return (
        !expected ||
        record(payment.type).repayment !== true ||
        payment.manuallyReversed !== false ||
        nativeDay(payment.date) !== expected.date ||
        minor(payment.amount, plan.digits) !== expected.paid ||
        BigInt(minor(payment.principalPortion ?? '0', plan.digits)) !==
          BigInt(expected.paid) -
            BigInt(expected.interestPaid ?? '0') -
            BigInt(expected.feePaid ?? '0') ||
        minor(payment.interestPortion ?? '0', plan.digits) !==
          (expected.interestPaid ?? '0') ||
        minor(payment.feeChargesPortion ?? '0', plan.digits) !==
          (expected.feePaid ?? '0') ||
        minor(payment.penaltyChargesPortion ?? '0', plan.digits) !== '0'
      );
    })
  )
    throw new Error('Native loan transactions differ from the reviewed source');
  return {
    disbursementId: id(disbursement.id),
    repayments: repayments.map((payment) => id(payment.id)),
  };
}

function verifyCharge(
  plan: Plan,
  row: Plan['rows'][number],
  loan: Row,
  acknowledgedRepayments: number,
) {
  if (!plan.fee) return;
  const [charge] = entries(loan.charges, 1, 1, 'native loan charge');
  const feePaid = row.payments
    .slice(0, acknowledgedRepayments)
    .reduce((sum, payment) => sum + BigInt(payment.feePaid ?? '0'), 0n);
  if (
    !charge ||
    charge.chargeId !== plan.fee.chargeId ||
    charge.penalty !== false ||
    record(charge.chargeTimeType).id !== '2' ||
    record(charge.chargeCalculationType).id !== '1' ||
    nativeDay(charge.dueDate) !== row.feeDueOn ||
    minor(charge.amount, plan.digits) !== plan.fee.amount ||
    BigInt(minor(charge.amountPaid ?? '0', plan.digits)) !== feePaid ||
    BigInt(minor(charge.amountOutstanding ?? '0', plan.digits)) !==
      BigInt(plan.fee.amount) - feePaid ||
    [charge.amountWaived, charge.amountWrittenOff].some(
      (value) => minor(value ?? '0', plan.digits) !== '0',
    )
  )
    throw new Error(
      'Native scheduled loan fee differs from the reviewed source and repayments',
    );
}

async function verifyPostedLoan(
  plan: Plan,
  row: Plan['rows'][number],
  saved: Row,
  loanId: string,
  read: (path: string) => Promise<Row>,
  requireExternalId: boolean,
) {
  const summary = record(saved.summary);
  if (
    saved.id !== loanId ||
    (requireExternalId && saved.externalId !== row.externalId) ||
    saved.clientId !== row.clientId ||
    saved.loanProductId !== plan.productId ||
    record(saved.status).active !== true ||
    minor(summary.principalOutstanding, plan.digits) !== row.outstanding ||
    (plan.interest &&
      minor(summary.interestOutstanding, plan.digits) !==
        row.interestOutstanding) ||
    (plan.fee &&
      minor(summary.feeChargesOutstanding ?? '0', plan.digits) !==
        row.feeOutstanding) ||
    BigInt(minor(summary.totalOutstanding, plan.digits)) !==
      BigInt(row.outstanding) +
        BigInt(row.interestOutstanding ?? '0') +
        BigInt(row.feeOutstanding ?? '0')
  )
    throw new Error(
      'Native active loan balance differs from the reviewed source',
    );
  verifySchedule(plan, row, record(saved.repaymentSchedule), true);
  verifyCharge(plan, row, saved, row.payments.length);
  const transactions = await verifyTransactions(
    plan,
    row,
    saved.transactions,
    row.payments.length,
    read,
  );
  return transactions;
}

export async function reconcileLoanBook(
  reader: Engine,
  input: unknown,
  reviewedFingerprint: string,
  nativeLoanIds?: Record<string, string>,
) {
  const plan = prepareLoanOpening(input);
  if (reader.tenant !== plan.tenant || reviewedFingerprint !== plan.fingerprint)
    throw new Error(
      'Loan reconciliation tenant or reviewed fingerprint does not match',
    );
  const references = nativeLoanIds === undefined ? null : record(nativeLoanIds);
  const mapping = references
    ? plan.rows.map((row) => id(references[row.sourceRef]))
    : null;
  if (
    references &&
    (Object.keys(references).length !== plan.rows.length ||
      new Set(mapping).size !== plan.rows.length)
  )
    throw new Error(
      'Use one distinct native loan ID for every reviewed source reference',
    );
  const read = async (path: string) =>
    record(await reader.request('GET', path));
  const results = [];
  const nativeMatched = new Set<string>();
  for (const [index, row] of plan.rows.entries()) {
    let loanId = mapping?.[index];
    try {
      const borrower = await read(`clients/${row.clientId}`);
      if (borrower.id !== row.clientId || borrower.officeId !== plan.officeId)
        throw new Error('Borrower belongs to a different office');
      if (!loanId) {
        const list = await read(
          `loans?externalId=${row.externalId}&limit=2&offset=0`,
        );
        const options = entries(list.pageItems, 0, 2, 'matched loans').filter(
          (candidate) => candidate.externalId === row.externalId,
        );
        if (options.length !== 1)
          throw new Error(
            options.length
              ? 'Ambiguous native loan reference'
              : 'Native loan reference missing',
          );
        loanId = id(options[0]!.id);
      }
      if (nativeMatched.has(loanId))
        throw new Error('Native loan matched more than once');
      nativeMatched.add(loanId);
      const saved = await read(`loans/${loanId}?associations=all`);
      const currency = record(saved.currency);
      if (
        currency.code !== plan.currency ||
        currency.decimalPlaces !== String(plan.digits)
      )
        throw new Error(
          'Native loan currency or precision differs from source',
        );
      await verifyPostedLoan(plan, row, saved, loanId, read, !mapping);
      results.push({
        sourceRef: row.sourceRef,
        loanId,
        status: 'matched',
        principalMinor: row.outstanding,
        interestMinor: row.interestOutstanding ?? '0',
        feeMinor: row.feeOutstanding ?? '0',
      });
    } catch (error) {
      const diagnostic = error instanceof Error ? error.message : '';
      const allowed =
        /^(?:Borrower belongs|Ambiguous native|Native loan|Native active|Missing native|Unexpected native|Invalid loan migration)/.test(
          diagnostic,
        );
      results.push({
        sourceRef: row.sourceRef,
        loanId: loanId ?? null,
        status: 'mismatch',
        reason: allowed ? diagnostic : 'Native evidence could not be verified',
      });
    }
  }
  const matched = results.filter((row) => row.status === 'matched').length;
  return {
    tenant: plan.tenant,
    officeId: plan.officeId,
    currency: plan.currency,
    digits: plan.digits,
    cutoff: plan.cutoff,
    fingerprint: plan.fingerprint,
    reviewed: {
      totalOutstandingMinor: plan.total,
      principalMinor: plan.rows
        .reduce((sum, row) => sum + BigInt(row.outstanding), 0n)
        .toString(),
      interestMinor: plan.interest?.expectedOutstandingMinor ?? '0',
      feeMinor: plan.fee?.expectedOutstandingMinor ?? '0',
    },
    matched,
    expected: plan.rows.length,
    reconciled: matched === plan.rows.length,
    results,
  };
}

/** Runs against a reviewed, cash-based bridge product with an independent approver. */
export async function importLoanOpening(
  maker: Engine,
  checker: Engine,
  input: unknown,
  approvedFingerprint: string,
  journal: Pick<LoanMigrationJournal, 'bind' | 'get' | 'dispatch' | 'tenant'>,
) {
  const plan = prepareLoanOpening(input);
  if (
    maker === checker ||
    maker.tenant !== plan.tenant ||
    checker.tenant !== plan.tenant ||
    journal.tenant !== plan.tenant ||
    approvedFingerprint !== plan.fingerprint
  )
    throw new Error(
      'Loan migration tenant, checker or review fingerprint does not match',
    );
  const read = async (path: string) => record(await maker.request('GET', path));
  const product = await read(`loanproducts/${plan.productId}`);
  const currency = record(product.currency);
  const mappings = record(product.accountingMappings);
  if (
    product.id !== plan.productId ||
    currency.code !== plan.currency ||
    currency.decimalPlaces !== String(plan.digits) ||
    record(product.accountingRule).id !== '2' ||
    record(mappings.fundSourceAccount).id !== plan.bridgeId ||
    record(mappings.loanPortfolioAccount).id !== plan.portfolioId ||
    minor(product.interestRatePerPeriod, 6) !== (plan.interest?.rate ?? '0') ||
    (plan.interest &&
      (record(product.interestType).id !==
        (plan.interest.method === 'declining' ? '0' : '1') ||
        (plan.interest.method === 'declining' &&
          record(product.amortizationType).id !== '0') ||
        record(mappings.interestOnLoanAccount).id !==
          plan.interest.incomeAccountId)) ||
    product.isInterestRecalculationEnabled === true ||
    product.multiDisburseLoan !== false
  )
    throw new Error(
      'Loan migration requires the reviewed cash product and interest configuration',
    );
  const productCharges = entries(
    product.charges ?? [],
    0,
    1,
    'configured charge',
  );
  if (plan.fee) {
    const charge = productCharges[0];
    if (
      !charge ||
      charge.id !== plan.fee.chargeId ||
      charge.active !== true ||
      charge.penalty !== false ||
      record(charge.chargeAppliesTo).id !== '1' ||
      record(charge.chargeTimeType).id !== '2' ||
      record(charge.chargeCalculationType).id !== '1' ||
      record(charge.chargePaymentMode).id !== '0' ||
      record(charge.currency).code !== plan.currency ||
      minor(charge.amount, plan.digits) !== plan.fee.amount ||
      record(mappings.incomeFromFeeAccount).id !== plan.fee.incomeAccountId ||
      (product.feeToIncomeAccountMappings != null &&
        (!Array.isArray(product.feeToIncomeAccountMappings) ||
          product.feeToIncomeAccountMappings.length))
    )
      throw new Error(
        'Native fixed scheduled fee configuration does not match the review',
      );
  } else if (productCharges.length) {
    throw new Error('Loan product includes unreviewed charges');
  }
  const frequency = (value: unknown) =>
    field(value, /^[1-9]\d{0,3}$/, 'repayment frequency');
  const every = frequency(product.repaymentEvery);
  const period = field(
    record(product.repaymentFrequencyType).id,
    /^[012]$/,
    'period type',
  );
  const dateFields = { locale: 'en', dateFormat: 'yyyy-MM-dd' };
  const decimal = (value: string, digits = plan.digits) => {
    const amount = value.padStart(digits + 1, '0');
    return digits
      ? `${amount.slice(0, -digits)}.${amount.slice(-digits)}`
      : amount;
  };
  const applications = new Map<string, Row>();

  function checkpoint(
    externalId: string,
    step: string,
    action: 'submit' | 'check',
    path: string,
    body: unknown,
  ) {
    return {
      externalId,
      fingerprint: plan.fingerprint,
      action: `${step}:${action}`,
      path,
      body,
      key: digest([plan.fingerprint, externalId, step, action], 'base64url'),
    };
  }
  const approval = (externalId: string, step: string, command: string) =>
    checkpoint(
      externalId,
      step,
      'check',
      `makercheckers/${command}?command=approve`,
      {},
    );
  function acknowledged(
    externalId: string,
    step: string,
    path: string,
    body: unknown,
  ) {
    const submitted = journal.get(
      checkpoint(externalId, step, 'submit', path, body),
    );
    return (
      submitted && journal.get(approval(externalId, step, submitted.commandId))
    );
  }
  const disburse = (row: Plan['rows'][number]) => ({
    ...dateFields,
    actualDisbursementDate: row.disbursedOn,
  });
  const repay = (payment: Plan['rows'][number]['payments'][number]) => ({
    ...dateFields,
    transactionDate: payment.date,
    transactionAmount: decimal(payment.paid),
  });

  for (const row of plan.rows) {
    const member = await read(`clients/${row.clientId}`);
    if (
      member.id !== row.clientId ||
      member.officeId !== plan.officeId ||
      member.active !== true
    )
      throw new Error(
        'Loan migration borrower is unavailable in the reviewed office',
      );
    const application = {
      ...dateFields,
      loanType: 'individual',
      clientId: row.clientId,
      productId: plan.productId,
      externalId: row.externalId,
      principal: decimal(row.principal),
      loanTermFrequency: (
        BigInt(every) * BigInt(row.schedule.length)
      ).toString(),
      loanTermFrequencyType: period,
      numberOfRepayments: String(row.schedule.length),
      repaymentEvery: every,
      repaymentFrequencyType: period,
      interestRatePerPeriod: plan.interest
        ? decimal(plan.interest.rate, 6)
        : '0',
      amortizationType: record(product.amortizationType).id,
      interestType: record(product.interestType).id,
      interestCalculationPeriodType: record(
        product.interestCalculationPeriodType,
      ).id,
      transactionProcessingStrategyCode:
        product.transactionProcessingStrategyCode,
      submittedOnDate: row.disbursedOn,
      expectedDisbursementDate: row.disbursedOn,
      ...(plan.fee
        ? {
            charges: [
              {
                chargeId: plan.fee.chargeId,
                amount: decimal(plan.fee.amount),
                dueDate: row.feeDueOn,
              },
            ],
          }
        : {}),
    };
    const list = await read(
      `loans?externalId=${row.externalId}&limit=1&offset=0`,
    );
    const submitted = journal.get(
      checkpoint(row.externalId, 'application', 'submit', 'loans', application),
    );
    const knownLoan = submitted
      ? journal.get(
          approval(row.externalId, 'application', submitted.commandId),
        )?.resourceId
      : undefined;
    if (
      !Array.isArray(list.pageItems) ||
      (knownLoan
        ? list.totalFilteredRecords !== '1' ||
          list.pageItems.length !== 1 ||
          record(list.pageItems[0]).id !== knownLoan
        : list.totalFilteredRecords !== '0' || list.pageItems.length)
    )
      throw new Error(
        'Existing loan migration reference requires reconciliation',
      );
    if (knownLoan) {
      const path = `loans/${knownLoan}`;
      const observed = await read(`${path}?associations=all`);
      if (
        observed.id !== knownLoan ||
        observed.externalId !== row.externalId ||
        observed.clientId !== row.clientId ||
        observed.loanProductId !== plan.productId
      )
        throw new Error(
          'Existing loan identity differs from the recorded opening',
        );
      verifySchedule(plan, row, record(observed.repaymentSchedule), false);
      const disbursed = acknowledged(
        row.externalId,
        'disbursement',
        `${path}?command=disburse`,
        disburse(row),
      );
      const paid = row.payments.filter((payment, index) =>
        acknowledged(
          row.externalId,
          `repayment-${index + 1}`,
          `${path}/transactions?command=repayment`,
          repay(payment),
        ),
      ).length;
      verifyCharge(plan, row, observed, paid);
      if (disbursed) {
        await verifyTransactions(plan, row, observed.transactions, paid, read);
      } else if (
        paid ||
        (observed.transactions != null &&
          (!Array.isArray(observed.transactions) ||
            observed.transactions.length))
      ) {
        throw new Error(
          'Unverified native loan transactions prevent migration restart',
        );
      }
    } else if (!submitted) {
      const quote = record(
        await maker.request(
          'POST',
          'loans?command=calculateLoanSchedule',
          application,
        ),
      );
      verifySchedule(plan, row, quote, false);
    }
    applications.set(row.sourceRef, application);
  }

  const configuration = await read('configurations');
  const settings = entries(
    configuration.globalConfiguration,
    1,
    1000,
    'native setting',
  );
  const commandPermissions = entries(
    await maker.request('GET', 'permissions?makerCheckerable=true'),
    1,
    1000,
    'native permission',
  );
  if (
    !settings.some(
      (setting) => setting.name === 'maker-checker' && setting.enabled === true,
    ) ||
    !['CREATE_LOAN', 'APPROVE_LOAN', 'DISBURSE_LOAN', 'REPAYMENT_LOAN'].every(
      (code) =>
        commandPermissions.some(
          (permission) =>
            permission.code === code && permission.selected === true,
        ),
    )
  )
    throw new Error(
      'Native independent approval is required for every loan migration command',
    );

  journal.bind(plan);
  const receipts = [];
  for (const row of plan.rows) {
    const dispatch = async (step: string, path: string, body: unknown) => {
      const submit = checkpoint(row.externalId, step, 'submit', path, body);
      const pending = await journal.dispatch(submit, () =>
        maker.request('POST', path, body, submit.key),
      );
      const check = approval(row.externalId, step, pending.commandId);
      const previous = journal.get(check);
      if (previous) return previous;
      const awaiting = entries(
        await checker.request('GET', 'makercheckers?entityName=LOAN'),
        0,
        1000,
        'pending approval',
      );
      if (!awaiting.some((item) => item.id === pending.commandId))
        throw new Error(
          'Loan migration command is missing from the independent approval queue',
        );
      return journal.dispatch(check, () =>
        checker.request('POST', check.path, check.body, check.key),
      );
    };
    const loanId = id(
      (await dispatch('application', 'loans', applications.get(row.sourceRef)))
        .resourceId,
    );
    const path = `loans/${loanId}`;
    await dispatch('approval', `${path}?command=approve`, {
      ...dateFields,
      approvedOnDate: row.disbursedOn,
    });
    await dispatch('disbursement', `${path}?command=disburse`, disburse(row));
    for (const [index, payment] of row.payments.entries()) {
      await dispatch(
        `repayment-${index + 1}`,
        `${path}/transactions?command=repayment`,
        repay(payment),
      );
    }
    const saved = await read(`${path}?associations=all`);
    const transactions = await verifyPostedLoan(
      plan,
      row,
      saved,
      loanId,
      read,
      true,
    );
    receipts.push({
      sourceRef: row.sourceRef,
      loanId,
      externalId: row.externalId,
      outstandingMinor: row.outstanding,
      ...(plan.interest
        ? { interestOutstandingMinor: row.interestOutstanding }
        : {}),
      ...(plan.fee ? { feeOutstandingMinor: row.feeOutstanding } : {}),
      ...transactions,
    });
  }
  return {
    fingerprint: plan.fingerprint,
    totalOutstandingMinor: plan.total,
    ...(plan.fee
      ? { totalFeeOutstandingMinor: plan.fee.expectedOutstandingMinor }
      : {}),
    ...(plan.interest
      ? {
          totalInterestOutstandingMinor: plan.interest.expectedOutstandingMinor,
        }
      : {}),
    receipts,
  };
}
