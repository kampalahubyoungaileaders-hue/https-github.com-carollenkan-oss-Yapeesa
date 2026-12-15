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
      let lastDate = disbursedOn;
      const payments = entries(row.payments, 0, 120, 'repayment').map(
        (item) => {
          const date = day(item.date);
          const paid = amount(item.amount);
          if (date < lastDate || date > cutoff || paid === '0')
            throw new Error(
              'Loan repayments must be positive, dated and in source order',
            );
          lastDate = date;
          return { date, paid };
        },
      );
      lastDate = disbursedOn;
      const schedule = entries(row.schedule, 1, 120, 'instalment').map(
        (item) => {
          const dueOn = day(item.dueOn);
          const due = amount(item.due);
          const remaining = amount(item.outstanding);
          if (
            dueOn <= lastDate ||
            due === '0' ||
            BigInt(remaining) > BigInt(due)
          )
            throw new Error(
              'Loan instalment dates or balances are inconsistent',
            );
          lastDate = dueOn;
          return { dueOn, due, outstanding: remaining };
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
        (sum, item) => sum + BigInt(item.paid),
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
      return {
        sourceRef,
        clientId,
        disbursedOn,
        principal,
        outstanding,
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
  };
  return {
    ...reviewed,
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
        (final &&
          minor(period.principalOutstanding, plan.digits) !==
            expected.outstanding)
      );
    })
  )
    throw new Error(
      'Native loan instalments differ from the reviewed source schedule',
    );
}

function verifyTransactions(
  plan: Plan,
  row: Plan['rows'][number],
  raw: unknown,
  acknowledgedRepayments: number,
) {
  const [disbursement, ...repayments] = entries(
    raw,
    1,
    121,
    'native transaction',
  ).sort((a, b) => (BigInt(id(a.id)) < BigInt(id(b.id)) ? -1 : 1));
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
        minor(payment.principalPortion, plan.digits) !== expected.paid
      );
    })
  )
    throw new Error('Native loan transactions differ from the reviewed source');
  return {
    disbursementId: id(disbursement.id),
    repayments: repayments.map((payment) => id(payment.id)),
  };
}

/** Runs against a reviewed, cash-based bridge product. All writes require an independent approver. */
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
    minor(product.interestRatePerPeriod, 6) !== '0' ||
    product.multiDisburseLoan !== false ||
    (product.charges != null &&
      (!Array.isArray(product.charges) || product.charges.length))
  )
    throw new Error(
      'Loan migration requires the reviewed zero-interest cash product',
    );
  const frequency = (value: unknown) =>
    field(value, /^[1-9]\d{0,3}$/, 'repayment frequency');
  const every = frequency(product.repaymentEvery);
  const period = field(
    record(product.repaymentFrequencyType).id,
    /^[012]$/,
    'period type',
  );
  const dateFields = { locale: 'en', dateFormat: 'yyyy-MM-dd' };
  const decimal = (value: string) => {
    const amount = value.padStart(plan.digits + 1, '0');
    return plan.digits
      ? `${amount.slice(0, -plan.digits)}.${amount.slice(-plan.digits)}`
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
      interestRatePerPeriod: '0',
      amortizationType: record(product.amortizationType).id,
      interestType: record(product.interestType).id,
      interestCalculationPeriodType: record(
        product.interestCalculationPeriodType,
      ).id,
      transactionProcessingStrategyCode:
        product.transactionProcessingStrategyCode,
      submittedOnDate: row.disbursedOn,
      expectedDisbursementDate: row.disbursedOn,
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
      if (disbursed) {
        verifyTransactions(plan, row, observed.transactions, paid);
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
    const summary = record(saved.summary);
    if (
      saved.id !== loanId ||
      saved.externalId !== row.externalId ||
      saved.clientId !== row.clientId ||
      saved.loanProductId !== plan.productId ||
      record(saved.status).active !== true ||
      minor(summary.principalOutstanding, plan.digits) !== row.outstanding ||
      minor(summary.totalOutstanding, plan.digits) !== row.outstanding
    )
      throw new Error(
        'Native active loan balance differs from the reviewed source',
      );
    verifySchedule(plan, row, record(saved.repaymentSchedule), true);
    const transactions = verifyTransactions(
      plan,
      row,
      saved.transactions,
      row.payments.length,
    );
    receipts.push({
      sourceRef: row.sourceRef,
      loanId,
      externalId: row.externalId,
      outstandingMinor: row.outstanding,
      ...transactions,
    });
  }
  return {
    fingerprint: plan.fingerprint,
    totalOutstandingMinor: plan.total,
    receipts,
  };
}
