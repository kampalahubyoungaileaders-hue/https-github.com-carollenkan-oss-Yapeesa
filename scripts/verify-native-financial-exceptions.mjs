import { readRescheduleDraft } from '../apps/api/src/lender-loans.ts';
import assert from 'node:assert/strict';
import {
  loanHash,
  verifyLoanAudit,
} from '../apps/api/src/lender-loan-native.ts';
import { fineractMinor } from '../apps/api/src/fineract.ts';
import {
  nativeReportPath,
  nativeReportResult,
  reportDefinition,
} from '../apps/api/src/sacco-reports.ts';
import { localStaffPassword } from './fineract-test-credentials.mjs';

const day = (parts) =>
  parts.map((part) => String(part).padStart(2, '0')).join('-');
const offsetDay = (today, offset) => {
  const date = new Date(today + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
};

export async function verifyNativeFinancialExceptions(
  operator,
  institution,
  connect,
  username,
) {
  assert.match(operator.tenant, /^yp_sc_[a-f0-9]{10}_sacco$/);
  const get = (path) => operator.request('GET', path);
  const options = { locale: 'en', dateFormat: 'yyyy-MM-dd' };
  const identity = (receipt) => {
    assert.match(receipt.resourceId ?? '', /^[1-9]\d*$/);
    return receipt.resourceId;
  };
  const auth = await operator.request('POST', 'authentication', {
    username,
    password: connect.password,
  });
  assert.equal(auth.authenticated, true);
  const account = await get(`users/${auth.userId}`);
  const reviewer = {
    username: 'yp_exception_reviewer',
    password: localStaffPassword(),
  };
  const office = (await get('offices'))[0].id;
  const createActor = async (credentials, roles) => {
    await operator.request('POST', 'users', {
      username: credentials.username,
      password: credentials.password,
      repeatPassword: credentials.password,
      firstname: 'Disposable',
      lastname: 'FinancialOperator',
      email: `${credentials.username}@example.invalid`,
      officeId: office,
      roles,
      sendPasswordToEmail: false,
      isSelfServiceUser: false,
      passwordNeverExpires: true,
    });
    return connect.actor(credentials);
  };
  const checker = await createActor(
    reviewer,
    account.selectedRoles.map(({ id }) => id),
  );
  const role = identity(
    await operator.request('POST', 'roles', {
      name: 'Disposable adjustment and write-off maker',
      description: 'Loan exception maker with no approval privileges',
    }),
  );
  await operator.request('PUT', `roles/${role}/permissions`, {
    permissions: { WRITEOFF_LOAN: true, ADJUST_LOAN: true, READ_LOAN: true },
  });
  const makerCredentials = {
    username: 'yp_writeoff_maker',
    password: localStaffPassword(),
  };
  const writeoffMaker = await createActor(makerCredentials, [role]);
  const makerIdentity = await writeoffMaker.request(
    'POST',
    'authentication',
    makerCredentials,
  );
  assert.equal(makerIdentity.authenticated, true);
  assert(
    makerIdentity.permissions.includes('ADJUST_LOAN'),
    'Disposable maker did not receive the configured native loan adjustment permission',
  );
  assert(!makerIdentity.permissions.includes('ADJUST_LOAN_CHECKER'));
  assert(!makerIdentity.permissions.includes('ALL_FUNCTIONS'));
  const post = async (path, data, beforeApproval, actor = operator) => {
    try {
      const submitted = await actor.request('POST', path, data);
      if (beforeApproval) await beforeApproval();
      else if (submitted.resourceId) return submitted;
      assert.match(submitted.commandId ?? '', /^[1-9]\d*$/);
      return await checker.request(
        'POST',
        `makercheckers/${submitted.commandId}?command=approve`,
        {},
      );
    } catch (error) {
      throw new Error(
        `Disposable financial operation ${path} failed (${error.code ?? error.name})`,
        { cause: error },
      );
    }
  };
  const today = new Date().toISOString().slice(0, 10);
  const began = offsetDay(today, -70);
  const moved = offsetDay(today, 15);
  const clientId = identity(
    await post('clients', {
      ...options,
      officeId: office,
      firstname: 'Internal',
      lastname: 'Exceptions',
      legalFormId: '1',
      submittedOnDate: began,
      active: true,
      activationDate: began,
    }),
  );
  const product = await get(`loanproducts/${institution.products.flat}`);
  const issue = async () => {
    const id = identity(
      await post('loans', {
        ...options,
        clientId,
        productId: product.id,
        principal: product.principal,
        loanTermFrequency: product.numberOfRepayments,
        loanTermFrequencyType: product.repaymentFrequencyType.id,
        numberOfRepayments: product.numberOfRepayments,
        repaymentEvery: product.repaymentEvery,
        repaymentFrequencyType: product.repaymentFrequencyType.id,
        interestRatePerPeriod: product.interestRatePerPeriod,
        amortizationType: product.amortizationType.id,
        interestType: product.interestType.id,
        interestCalculationPeriodType: product.interestCalculationPeriodType.id,
        transactionProcessingStrategyCode:
          product.transactionProcessingStrategyCode,
        expectedDisbursementDate: began,
        submittedOnDate: began,
        loanType: 'individual',
      }),
    );
    await post(`loans/${id}?command=approve`, {
      ...options,
      approvedOnDate: began,
    });
    await post(`loans/${id}?command=disburse`, {
      ...options,
      actualDisbursementDate: began,
    });
    return id;
  };
  const loan = (id) => get(`loans/${id}?associations=all`);
  const due = (state) =>
    state.repaymentSchedule.periods.find((row) => row.period === '1');
  const minor = (value) => fineractMinor(value, 0);
  const riskName = 'Yapesa Portfolio At Risk';
  const riskEntry = (await get('reports?fields=id%2CreportName')).find(
    ({ reportName }) => reportName === riskName,
  );
  assert(riskEntry);
  const riskDefinition = reportDefinition(
    await get(`reports/${riskEntry.id}`),
    [`READ_${riskName}`],
  );
  const atRisk = async () => {
    const parameters = { officeId: office, currencyCode: 'UGX' };
    const risk = nativeReportResult(
      riskDefinition,
      parameters,
      await get(nativeReportPath(riskDefinition, parameters)),
    );
    const column = risk.columns.indexOf('principal_at_risk_over_1_day');
    assert(column >= 0 && risk.rows.length === 1);
    return minor(risk.rows[0][column]);
  };
  const arrears = await issue();
  const original = await loan(arrears);
  assert.equal(original.status.active, true);
  assert(day(due(original).dueDate) < today);
  assert.equal(minor(due(original).totalOutstandingForPeriod), '101000');
  assert.equal(await atRisk(), '100000');
  let rescheduleFailure;
  try {
    const rescheduleTemplate = await get('rescheduleloans/template');
    let reason = rescheduleTemplate.rescheduleReasons?.[0]?.id;
    if (!reason) {
      const code = (await get('codes')).find(
        (row) => row.name === 'LoanRescheduleReason',
      );
      assert(code, 'Native rescheduling reason catalogue missing');
      const name = 'Disposable repayment adjustment';
      const path = `codes/${code.id}/codevalues`;
      await post(path, { name, position: '1', isActive: true });
      const entry = (await get(path)).find((value) => value.name === name);
      assert(entry, 'Native reschedule reason did not read back');
      reason = entry.id;
    }
    const request = {
      ...options,
      loanId: arrears,
      rescheduleFromDate: day(due(original).dueDate),
      adjustedDueDate: moved,
      submittedOnDate: today,
      rescheduleReasonId: reason,
      rescheduleReasonComment: 'Disposable later due date',
      recalculateInterest: false,
    };
    const reschedule = identity(await post('rescheduleloans', request));
    assert.equal(
      await readRescheduleDraft(
        (method, path) => operator.request(method, path),
        reschedule,
        request,
        clientId,
      ),
      '1',
    );
    await assert.rejects(
      readRescheduleDraft(
        (method, path) => operator.request(method, path),
        reschedule,
        { ...request, adjustedDueDate: offsetDay(moved, 1) },
        clientId,
      ),
      { code: 'LENDER_LOAN_REVIEW_CHANGED' },
    );
    assert.equal(
      day(due(await loan(arrears)).dueDate),
      day(due(original).dueDate),
    );
    await checker.request(
      'POST',
      `rescheduleloans/${reschedule}?command=approve`,
      {
        ...options,
        approvedOnDate: today,
      },
    );
    const movedLoan = await loan(arrears);
    assert.equal(day(due(movedLoan).dueDate), moved);
    assert.equal(minor(movedLoan.summary.totalOutstanding), '101000');
    assert.equal(await atRisk(), '0');
    console.log('Native arrears and approved rescheduling reconciled');
  } catch (error) {
    rescheduleFailure = error;
    console.error(
      'Native rescheduling verification failed',
      error.code ?? error.message,
    );
  }

  const corrected = await issue();
  const paymentTypeId = institution.transferPaymentType;
  assert.match(paymentTypeId ?? '', /^[1-9]\d*$/);
  const inspect = async (step, run) => {
    try {
      return await run();
    } catch (error) {
      throw new Error(
        `Native repayment correction failed during ${step} (${error.code ?? error.name})`,
        { cause: error },
      );
    }
  };
  const repayment = identity(
    await post(`loans/${corrected}/transactions?command=repayment`, {
      ...options,
      transactionDate: today,
      transactionAmount: '25000',
      paymentTypeId,
    }),
  );
  const originalPath = `loans/${corrected}/transactions/${repayment}`;
  const originalRepayment = await inspect('original receipt read', () =>
    get(originalPath),
  );
  assert.equal(
    originalRepayment.paymentDetailData.paymentType.id,
    paymentTypeId,
  );
  assert.equal(day(originalRepayment.date), today);
  const correction = {
    ...options,
    transactionDate: today,
    transactionAmount: '20000',
    paymentTypeId,
    note: `Repayment ${repayment}: Disposable repayment correction`,
  };
  const submitted = await inspect('maker submission', () =>
    writeoffMaker.request('POST', originalPath, correction),
  );
  assert.match(submitted.commandId ?? '', /^[1-9]\d*$/);
  assert.equal(
    minor((await loan(corrected)).summary.totalOutstanding),
    '76000',
  );
  assert.equal((await get(originalPath)).manuallyReversed, false);
  const queue = await inspect('review queue read', () =>
    checker.request('GET', 'makercheckers?includeJson=true'),
  );
  const item = queue.find((row) => row.id === submitted.commandId);
  assert.deepEqual(
    verifyLoanAudit('correct', item, loanHash(correction), 'unused', corrected),
    correction,
  );
  const replacement = identity(
    await inspect('independent approval', () =>
      checker.request(
        'POST',
        `makercheckers/${submitted.commandId}?command=approve`,
        {},
      ),
    ),
  );
  assert.notEqual(replacement, repayment);
  assert.equal((await get(originalPath)).manuallyReversed, true);
  const updated = await get(`loans/${corrected}/transactions/${replacement}`);
  assert.equal(updated.paymentDetailData.paymentType.id, paymentTypeId);
  assert.equal(day(updated.date), today);
  const correctedLoan = await loan(corrected);
  assert.equal(minor(correctedLoan.summary.totalOutstanding), '81000');
  assert.equal(minor(correctedLoan.summary.totalRepayment), '20000');
  const activeRepayments = correctedLoan.transactions.filter(
    (transaction) =>
      transaction.type.repayment && !transaction.manuallyReversed,
  );
  assert.equal(activeRepayments.length, 1);
  assert.equal(minor(activeRepayments[0].amount), '20000');
  console.log('Native repayment correction reconciled');

  const writtenOff = await issue();
  await post(
    `loans/${writtenOff}/transactions?command=writeoff`,
    {
      ...options,
      transactionDate: today,
      note: 'Disposable independently approved write-off',
    },
    async () => {
      const pending = await loan(writtenOff);
      assert.equal(pending.status.active, true);
      assert.equal(minor(pending.summary.totalOutstanding), '101000');
    },
    writeoffMaker,
  );
  const written = await loan(writtenOff);
  assert.equal(written.status.closedWrittenOff, true);
  assert.equal(minor(written.summary.totalOutstanding), '0');
  assert.equal(minor(written.summary.totalWrittenOff), '101000');
  console.log('Native independent write-off reconciled');

  const savings = identity(
    await post('savingsaccounts', {
      ...options,
      clientId,
      productId: institution.products.savings,
      submittedOnDate: today,
    }),
  );
  await post(`savingsaccounts/${savings}?command=approve`, {
    ...options,
    approvedOnDate: today,
  });
  await post(`savingsaccounts/${savings}?command=activate`, {
    ...options,
    activatedOnDate: today,
  });
  const balance = async () =>
    minor((await get(`savingsaccounts/${savings}`)).summary.accountBalance);
  const cashLedger = async () => {
    const journal = await get('journalentries?limit=200&offset=0');
    assert.equal(
      journal.totalFilteredRecords,
      String(journal.pageItems.length),
    );
    const amounts = (id) =>
      journal.pageItems
        .filter((entry) => entry.glAccountId === id)
        .reduce((total, entry) => {
          const side = entry.entryType.value.toUpperCase();
          assert(['DEBIT', 'CREDIT'].includes(side));
          return (
            total + BigInt(minor(entry.amount)) * (side === 'DEBIT' ? 1n : -1n)
          );
        }, 0n);
    return [
      amounts(institution.accounts.cash),
      amounts(institution.accounts.savings),
    ];
  };
  const beforeSavings = await cashLedger();
  const payment = identity(
    await post(`savingsaccounts/${savings}/transactions?command=deposit`, {
      ...options,
      transactionDate: today,
      transactionAmount: '3000',
      paymentTypeId: institution.cashPaymentType,
    }),
  );
  assert.equal(await balance(), '3000');
  assert.deepEqual(await cashLedger(), [
    beforeSavings[0] + 3000n,
    beforeSavings[1] - 3000n,
  ]);
  const withdrawal = identity(
    await post(`savingsaccounts/${savings}/transactions?command=withdrawal`, {
      ...options,
      transactionDate: today,
      transactionAmount: '1200',
      paymentTypeId: institution.cashPaymentType,
    }),
  );
  assert.equal(await balance(), '1800');
  assert.deepEqual(await cashLedger(), [
    beforeSavings[0] + 1800n,
    beforeSavings[1] - 1800n,
  ]);
  await post(
    `savingsaccounts/${savings}/transactions/${withdrawal}?command=undo`,
    {},
  );
  assert.equal(await balance(), '3000');
  assert.deepEqual(await cashLedger(), [
    beforeSavings[0] + 3000n,
    beforeSavings[1] - 3000n,
  ]);
  await post(
    `savingsaccounts/${savings}/transactions/${payment}?command=undo`,
    {},
  );
  assert.equal(await balance(), '0');
  assert.deepEqual(await cashLedger(), beforeSavings);
  console.log('Native savings cash corrections and general ledger reconciled');
  if (rescheduleFailure) throw rescheduleFailure;
  return {
    pastDueInstallmentMinor: '101000',
    rescheduledOutstandingMinor: '101000',
    correctedOutstandingMinor: '81000',
    writtenOffMinor: '101000',
    reversedSavingsDepositMinor: '3000',
    reversedSavingsWithdrawalMinor: '1200',
    savingsCashAndLiabilityJournalsReconciled: true,
  };
}
