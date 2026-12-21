import { cashJournalReport } from '../apps/api/src/sacco-cash-journal.ts';
import {
  installKycTable,
  kycNativePermissions,
  kycTableName,
} from '../apps/api/src/kyc-native.ts';
import { Buffer } from 'node:buffer';
import {
  boardMetrics,
  boardBalanced,
} from '../apps/web/src/board-dashboard.ts';
import { installCashReport } from '../apps/api/src/sacco-report-setup.ts';
import { cashAssignmentDate } from '../apps/api/src/sacco-cash-count.ts';
import { cashierCashReport } from '../apps/api/src/sacco-cash-report.ts';
import {
  cashCustodyReport,
  cashCloseReport,
  installCashCloseReport,
  installCashCustodyReport,
  cashierDayReport,
  installCashierDayReport,
  installCashJournalReport,
  cashPostingQueueReport,
  installCashPostingQueueReport,
} from '../apps/api/src/sacco-cash-custody.ts';
import {
  installPendingApprovalReport,
  pendingApprovalPermission,
  pendingApprovalReport,
} from '../apps/api/src/sacco-pending-recovery.ts';
import assert from 'node:assert/strict';
import pg from 'pg';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { v7 } from 'uuid';
import { Fineract, fineractMinor } from '../apps/api/src/fineract.ts';
import { ApiError } from '../apps/api/src/backend.ts';
import { canonical } from '../apps/api/src/sacco-admission.ts';
import {
  activationCommand,
  activationReview,
  borrowerCommand,
  borrowerReview,
  requireBorrowerChecker,
  verifyActivationBorrower,
} from '../apps/api/src/lender-borrowers.ts';
import { readLenderCollections } from '../apps/api/src/lender-collections.ts';
import { accountingReportTemplates } from '../apps/api/src/sacco-report-templates.ts';
import { buildApp } from '../apps/api/src/app.ts';
import { readConfig } from '../apps/api/src/config.ts';
import { localStaffPassword } from './fineract-test-credentials.mjs';
import { totp } from './totp.ts';
assert.equal(
  process.env.FINERACT_LOCAL_SACCO_PROOF,
  '1',
  'Explicit disposable financial proof required',
);
const config = readConfig();
assert(config);
for (const url of [config.supabaseUrl, process.env.TEST_DB_URL])
  assert(
    ['localhost', '127.0.0.1'].includes(new URL(url).hostname),
    'Disposable local identities only',
  );
const endpoint = {
  url: 'https://127.0.0.1:8443/fineract-provider/api/v1/',
  localTest: true,
};
const bootstrap = {
  username: process.env.FINERACT_LOCAL_ADMIN_USER ?? 'mifos',
  password: process.env.FINERACT_LOCAL_ADMIN_PASSWORD ?? 'password',
};
const root = new Fineract(endpoint, 'default', bootstrap),
  prefix = `yp_sc_${randomBytes(5).toString('hex')}`;
config.fineractInstances = {
  local_sacco: endpoint,
  local_lender: { ...endpoint, cashDisbursement: true },
};
config.fineractProvisioners = {
  local_sacco: { default: bootstrap },
  local_lender: { default: bootstrap },
};
const app = buildApp(config),
  cookies = new Map();
let validationFields = [];
app.addHook('onError', (_request, _reply, error, done) => {
  validationFields = Array.isArray(error.validation)
    ? error.validation.map((v) => `${v.instancePath}:${v.keyword}`)
    : [];
  done();
});
let stage = 'setup',
  oldConfiguration,
  oldPermissionSettings,
  oldPostingJob;
const iso = (days) => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  },
  start = iso(-60),
  today = iso(0);
const scalarId = (result) => {
  assert(
    result &&
      typeof result.resourceId === 'string' &&
      /^[1-9]\d*$/.test(result.resourceId),
  );
  return result.resourceId;
};
async function native(actor, method, path, body, key) {
  try {
    return await actor.request(method, path, body, key);
  } catch (error) {
    throw new Error(
      `Native contract failed at ${stage}: ${method} ${path.split('?')[0]} ${error.code ?? 'FAILED'} fields=${error.fields?.join(',') ?? ''}`,
      { cause: error },
    );
  }
}
async function call(label, method, url, payload) {
  // Respect the production 30/minute command limit; never retry a write.
  if (method === 'POST' && url.endsWith('/commands'))
    await new Promise((resolve) => setTimeout(resolve, 2100));
  validationFields = [];
  const r = await app.inject({
    method,
    url,
    headers: {
      origin: config.webOrigin,
      ...(cookies.has(label) ? { cookie: cookies.get(label) } : {}),
    },
    ...(payload ? { payload } : {}),
    remoteAddress: `127.0.2.${{ root: 101, maker: 102, checker: 103, member: 104 }[label]}`,
  });
  for (const c of r.cookies)
    if (c.name === 'yapesa_session') cookies.set(label, `${c.name}=${c.value}`);
  return r;
}
async function ok(label, method, url, payload) {
  const r = await call(label, method, url, payload);
  if (r.statusCode !== 200) {
    const e = r.json();
    throw new Error(
      `SACCO contract failed at ${stage}: ${method} ${url.split('?')[0]} ${r.statusCode} ${e.error} fields=${e.fields?.join(',') ?? ''} validation=${validationFields.join(',')}`,
    );
  }
  return r.json();
}
async function login(label, fixture) {
  await ok(label, 'POST', '/api/auth/login', {
    phone: process.env[`TEST_${fixture}_PHONE`],
    pin: process.env.TEST_PIN,
  });
  await ok(label, 'POST', '/api/auth/mfa/verify', {
    factor_id: process.env[`TEST_${fixture}_FACTOR`],
    code: totp(process.env[`TEST_${fixture}_TOTP`]),
  });
}
let org;
const setup = (action, extra) =>
  ok('root', 'POST', '/api/admin/saccos', {
    request_id: v7(),
    device_id: v7(),
    action,
    reason: 'Disposable native SACCO acceptance',
    ...extra,
  });
async function queue(label = 'checker') {
  const result = await ok(label, 'GET', `/api/saccos/${org}/records/approvals`);
  return result.pageItems;
}
async function submit(operation, values = {}, record, subRecord) {
  const command = {
    request_id: v7(),
    operation,
    values,
    ...(record ? { record } : {}),
    ...(subRecord ? { sub_record: subRecord } : {}),
  };
  const result = await ok(
    'maker',
    'POST',
    `/api/saccos/${org}/commands`,
    command,
  );
  assert(['succeeded', 'awaiting_approval'].includes(result.status));
  if (operation === 'loan.reschedule.request') {
    assert.equal(result.status, 'succeeded');
    assert.equal(result.result.status, 'recorded');
    assert.match(result.result.resource_id, /^[1-9]\d*$/);
  } else if (result.status === 'succeeded') {
    assert(result.result.command_id);
  }
  return { command, result };
}
async function check(pending, beforeExecute) {
  if (pending.result.status === 'awaiting_approval') {
    const proposal = pending.result.id;
    const hash = pending.result.result.review_hash;
    const self = await call('maker', 'POST', `/api/saccos/${org}/commands`, {
      request_id: v7(),
      operation: 'checker.approve',
      record: proposal,
      review_hash: hash,
      values: {},
    });
    assert.equal(self.statusCode, 403);
    const approved = await ok(
      'checker',
      'POST',
      `/api/saccos/${org}/commands`,
      {
        request_id: v7(),
        operation: 'checker.approve',
        record: proposal,
        review_hash: hash,
        values: {},
      },
    );
    assert.equal(approved.status, 'approved');
    if (beforeExecute) await beforeExecute();
    const command = {
      request_id: v7(),
      operation: 'approval.execute',
      record: proposal,
      review_hash: hash,
      values: {},
    };
    const executed = await ok(
      'maker',
      'POST',
      `/api/saccos/${org}/commands`,
      command,
    );
    assert.equal(
      executed.status,
      'succeeded',
      `${pending.command.operation} failed at ${stage}: ${executed.result?.error ?? 'no error code'}`,
    );
    assert.deepEqual(
      await ok('maker', 'POST', `/api/saccos/${org}/commands`, command),
      executed,
    );
    return pending.command.operation === 'cashier.assign'
      ? executed.result.sub_resource_id
      : executed.result.resource_id;
  }

  const commandId = pending.result.result.command_id;
  const own = (await queue('maker')).find((row) => row.id === commandId);
  if (own) assert(!own.can_check, 'Requester must not check own command');
  const denied = await call('maker', 'POST', `/api/saccos/${org}/commands`, {
    request_id: v7(),
    operation: 'checker.approve',
    record: commandId,
    review_hash:
      own?.review_hash ??
      (await queue()).find((row) => row.id === commandId)?.review_hash,
    values: {},
  });
  assert([403, 409].includes(denied.statusCode), 'Self-check must fail');
  const item = (await queue()).find((row) => row.id === commandId);
  assert(
    item?.can_check,
    'Independent checker must see the exact recorded command',
  );
  const result = await ok('checker', 'POST', `/api/saccos/${org}/commands`, {
    request_id: v7(),
    operation: 'checker.approve',
    record: commandId,
    review_hash: item.review_hash,
    values: {},
  });
  assert.equal(result.status, 'succeeded');
  return result.result.resource_id;
}
async function execute(operation, values = {}, record) {
  return check(await submit(operation, values, record));
}
try {
  stage = 'clean disposable engine';
  const journals = await native(root, 'GET', 'journalentries?limit=1&offset=0');
  assert.equal(
    journals.totalFilteredRecords,
    '0',
    'Refuse to mix fixtures into an engine with financial records',
  );
  const offices = await native(root, 'GET', 'offices'),
    office = offices[0].id;
  const configuration = await native(root, 'GET', 'configurations');
  oldConfiguration = configuration.globalConfiguration.find(
    (c) => c.name === 'maker-checker',
  );
  assert(oldConfiguration);
  const policies = await native(
    root,
    'GET',
    'permissions?makerCheckerable=true',
  );
  oldPermissionSettings = Object.fromEntries(
    policies.map((p) => [p.code, p.selected]),
  );
  stage = 'configured native accounting reports';
  const reportTemplate = await native(root, 'GET', 'reports/template');
  const reportDefinitions = [];
  for (const template of accountingReportTemplates) {
    const name =
      template.key === 'collections-due'
        ? template.name
        : `${prefix} ${template.name}`;
    const reportParameters = template.parameters.map((key) => {
      const candidates = reportTemplate.allowedParameters;
      const match = candidates.find((p) =>
        (key === 'officeId'
          ? /office/i
          : key === 'currencyCode'
            ? /currency/i
            : key === 'startDate'
              ? /start.*date|date.*start/i
              : /end.*date|date.*end/i
        ).test(p.parameterName),
      );
      assert(match, `Native report parameter unavailable: ${key}`);
      return { parameterId: match.id, reportParameterName: key };
    });
    const reportId = scalarId(
      await native(root, 'POST', 'reports', {
        reportName: name,
        reportType: 'Table',
        reportCategory: template.category ?? 'Accounting',
        reportSql: template.sql,
        useReport: true,
        reportParameters,
        description: 'Disposable versioned Yapesa accounting report acceptance',
      }),
    );
    reportDefinitions.push({ template, name, id: reportId });
  }
  const reportRequest = root.request.bind(root);
  assert.equal((await installCashReport(reportRequest)).created, true);
  assert.equal((await installCashReport(reportRequest)).created, false);
  assert.equal((await installCashCustodyReport(reportRequest)).created, true);
  assert.equal((await installCashCustodyReport(reportRequest)).created, false);
  const closeReport = await installCashCloseReport(reportRequest);
  assert.equal(closeReport.created, true);
  const dayReport = await installCashierDayReport(reportRequest);
  assert.equal(dayReport.created, true);
  assert.equal((await installCashierDayReport(reportRequest)).created, false);
  const journalReport = await installCashJournalReport(reportRequest);
  assert.equal(journalReport.created, true);
  assert.equal((await installCashJournalReport(reportRequest)).created, false);
  const postingQueueReport = await installCashPostingQueueReport(reportRequest);
  assert.equal(postingQueueReport.created, true);
  const recoveryReport = await installPendingApprovalReport(reportRequest);
  assert.equal(recoveryReport.created, true);
  assert.equal(
    (await installPendingApprovalReport(reportRequest)).created,
    false,
  );
  assert.equal((await installKycTable(root.request.bind(root))).created, true);
  assert.equal((await installKycTable(root.request.bind(root))).created, false);
  const allPermissions = await native(root, 'GET', 'permissions'),
    available = new Set(allPermissions.map((p) => p.code));
  const actions = [
    'CREATE_TELLER',
    'ALLOCATECASHIER_TELLER',
    'ALLOCATECASHTOCASHIER_TELLER',
    'SETTLECASHFROMCASHIER_TELLER',
    'CREATE_CLIENT',
    'ACTIVATE_CLIENT',
    'CLOSE_CLIENT',
    'CREATE_SAVINGSACCOUNT',
    'APPROVE_SAVINGSACCOUNT',
    'ACTIVATE_SAVINGSACCOUNT',
    'DEPOSIT_SAVINGSACCOUNT',
    'WITHDRAWAL_SAVINGSACCOUNT',
    'CREATE_SHAREACCOUNT',
    'APPROVE_SHAREACCOUNT',
    'ACTIVATE_SHAREACCOUNT',
    'CREATE_DIVIDEND_SHAREPRODUCT',
    'APPROVE_DIVIDEND_SHAREPRODUCT',
    'CREATE_LOAN',
    'APPROVE_LOAN',
    'DISBURSE_LOAN',
    'REPAYMENT_LOAN',
    'WRITEOFF_LOAN',
    'CREATE_RESCHEDULELOAN',
    'APPROVE_RESCHEDULELOAN',
  ];
  const independent = new Set([
    'CREATE_RESCHEDULELOAN',
    'APPROVE_RESCHEDULELOAN',
    'CLOSE_CLIENT',
    'CREATE_TELLER',
    'ALLOCATECASHIER_TELLER',
    'ALLOCATECASHTOCASHIER_TELLER',
    'SETTLECASHFROMCASHIER_TELLER',
    'CREATE_SHAREACCOUNT',
    'APPROVE_SHAREACCOUNT',
    'ACTIVATE_SHAREACCOUNT',
    'CREATE_DIVIDEND_SHAREPRODUCT',
    'APPROVE_DIVIDEND_SHAREPRODUCT',
  ]);
  const nativeActions = actions.filter((code) => !independent.has(code));
  const reads = [
    ...kycNativePermissions,
    'READ_REPORT',
    `READ_${cashierCashReport.name}`,
    `READ_${cashCustodyReport.name}`,
    `READ_${cashierDayReport.name}`,
    `READ_${cashCloseReport.name}`,
    `READ_${cashPostingQueueReport.name}`,
    `READ_${cashJournalReport.name}`,
    pendingApprovalPermission,
    ...reportDefinitions.map((r) => `READ_${r.name}`),
    'READ_LOAN',
    'READ_LOANPRODUCT',
    'READ_RESCHEDULELOAN',
    'READ_CLIENT',
    'READ_SAVINGSACCOUNT',
    'READ_SAVINGSPRODUCT',
    'READ_PERMISSION',
    'READ_CONFIGURATION',
    'READ_AUDIT',
    'READ_OFFICE',
    'READ_STAFF',
    'READ_DIVIDEND_SHAREPRODUCT',
  ];
  // Fineract 1.12 excludes *_CHECKER from GET /permissions. The role
  // permission catalogue includes them; validate there before assigning them.
  for (const code of [...actions, ...reads])
    assert(available.has(code), `Pinned permission missing: ${code}`);
  async function actor(label, codes) {
    stage = `individual native ${label} identity`;
    const credentials = {
      username: `${prefix}_${label}`,
      password: localStaffPassword(),
    };
    const role = scalarId(
      await native(root, 'POST', 'roles', {
        name: `${prefix}_${label}`,
        description: 'Disposable SACCO acceptance only',
      }),
    );
    const catalogue = await native(root, 'GET', `roles/${role}/permissions`);
    const availableForRole = new Set(
      catalogue.permissionUsageData.map((permission) => permission.code),
    );
    for (const code of codes)
      assert(
        availableForRole.has(code),
        `Pinned role permission missing: ${code}`,
      );
    await native(root, 'PUT', `roles/${role}/permissions`, {
      permissions: Object.fromEntries(codes.map((code) => [code, true])),
    });
    const configured = await native(root, 'GET', `roles/${role}/permissions`);
    assert.deepEqual(
      configured.permissionUsageData
        .filter((permission) => permission.selected)
        .map((permission) => permission.code)
        .sort(),
      [...codes].sort(),
      'The disposable role must have exactly the requested permissions',
    );
    const staffId = ['maker', 'checker'].includes(label)
      ? scalarId(
          await native(root, 'POST', 'staff', {
            officeId: office,
            firstname: 'Local',
            lastname: `${label}CashStaff`,
            isLoanOfficer: false,
            joiningDate: start,
            dateFormat: 'yyyy-MM-dd',
            locale: 'en',
          }),
        )
      : undefined;
    const userId = scalarId(
      await native(root, 'POST', 'users', {
        username: credentials.username,
        firstname: 'Local',
        lastname: 'SaccoAcceptance',
        email: `${credentials.username}@example.invalid`,
        officeId: office,
        roles: [role],
        password: credentials.password,
        repeatPassword: credentials.password,
        sendPasswordToEmail: false,
        isSelfServiceUser: false,
        passwordNeverExpires: true,
      }),
    );
    return {
      credentials,
      userId,
      staffId,
      client: new Fineract(endpoint, 'default', credentials),
    };
  }
  const maker = await actor('maker', [
      ...reads,
      ...actions,
      ...nativeActions.map((p) => p + '_CHECKER'),
    ]),
    checker = await actor('checker', [
      ...reads,
      ...actions.filter((code) => independent.has(code)),
      ...nativeActions.map((p) => p + '_CHECKER'),
    ]);
  stage =
    'custody report permission and SQL preflight before financial fixtures';
  // No drawer or financial transaction exists yet; the authorised read must
  // still execute successfully and return no movements.
  const preflightPath = `runreports/${encodeURIComponent(cashCustodyReport.name)}?R_source=savings&R_transactionId=1&R_cashierId=1`;
  // Parse against the actual pinned database before the authorised report read.
  // EXPLAIN executes no financial statement and exposes concrete SQL diagnostics.
  const explainSql = cashCustodyReport.sql
    .replaceAll('${source}', 'savings')
    .replaceAll('${transactionId}', '1')
    .replaceAll('${cashierId}', '1')
    .replaceAll('${currentUserHierarchy}', '.1.');
  execFileSync(
    'docker',
    [
      'compose',
      '--env-file',
      '.env',
      '-f',
      'infra/fineract/docker-compose.yml',
      'exec',
      '-T',
      'db',
      'psql',
      '-U',
      'fineract',
      '-d',
      'fineract_default',
      '-X',
      '-v',
      'ON_ERROR_STOP=1',
    ],
    {
      input: `EXPLAIN select x.* from (${explainSql}) x;`,
      encoding: 'utf8',
      timeout: 20000,
      maxBuffer: 65536,
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );
  const custodyPreflight = await native(checker.client, 'GET', preflightPath);
  assert.deepEqual(custodyPreflight.data, []);
  // The pinned posting job is tenant-wide, not a per-product staff command.
  // Keep its broad scheduler permission out of customer actors and the API.
  const scheduler = await actor('scheduler', [
    'READ_SCHEDULER',
    'EXECUTEJOB_SCHEDULER',
  ]);
  const postingJobs = (await native(scheduler.client, 'GET', 'jobs')).filter(
    (job) => job.displayName === 'Post Dividends For Shares',
  );
  assert.equal(postingJobs.length, 1, 'Pinned dividend posting job required');
  const postingJob = postingJobs[0];
  await assert.rejects(
    () =>
      maker.client.request(
        'POST',
        `jobs/${postingJob.jobId}?command=executeJob`,
        {},
      ),
    { code: 'FINERACT_PERMISSION_DENIED' },
    'Customer maker must not execute tenant-wide jobs',
  );
  oldPostingJob = postingJob;
  assert.equal(postingJob.currentlyRunning, false);
  // Avoid a scheduled run racing the explicit, disposable acceptance run.
  await native(root, 'PUT', `jobs/${postingJob.jobId}`, {
    active: false,
  });
  async function runDividendPosting() {
    const path = `jobs/${postingJob.jobId}`;
    const before = await native(scheduler.client, 'GET', path);
    assert.equal(before.currentlyRunning, false);
    await native(scheduler.client, 'POST', `${path}?command=executeJob`, {});
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
      const job = await native(scheduler.client, 'GET', path);
      const history = job.lastRunHistory;
      if (
        !job.currentlyRunning &&
        history?.version !== before.lastRunHistory?.version &&
        history?.jobRunEndTime
      ) {
        assert.equal(history.status, 'success', 'Dividend job must complete');
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    assert.fail('Dividend posting job did not finish within 60 seconds');
  }
  stage = 'configured cash accounting product';
  const gl = {};
  for (const [name, type] of [
    ['cash', '1'],
    ['tellerCash', '1'],
    ['loanPortfolio', '1'],
    ['loanSuspense', '1'],
    ['savings', '2'],
    ['dividendPayable', '2'],
    ['equity', '3'],
    ['income', '4'],
    ['expense', '5'],
  ])
    gl[name] = scalarId(
      await native(root, 'POST', 'glaccounts', {
        name: `${prefix}_${name}`,
        glCode: `${prefix}_${name}`,
        manualEntriesAllowed: true,
        type,
        usage: '1',
        description: 'Disposable accounting fixture',
      }),
    );
  // Pinned native accounting requires financial activity 201 to debit the
  // dedicated dividend-payable liability when crediting members' savings.
  await native(root, 'POST', 'financialactivityaccounts', {
    financialActivityId: '201',
    glAccountId: gl.dividendPayable,
  });
  // Native teller cash posts between distinct vault and drawer asset accounts.
  for (const [financialActivityId, glAccountId] of [
    ['101', gl.cash],
    ['102', gl.tellerCash],
  ])
    await native(root, 'POST', 'financialactivityaccounts', {
      financialActivityId,
      glAccountId,
    });
  const currencies = await native(root, 'GET', 'currencies');
  const selected = currencies.selectedCurrencyOptions.map((c) => c.code);
  if (!selected.includes('UGX'))
    await native(root, 'PUT', 'currencies', {
      currencies: [...selected, 'UGX'],
    });
  const product = scalarId(
    await native(root, 'POST', 'savingsproducts', {
      name: `${prefix}_cash_savings`,
      shortName: randomBytes(2).toString('hex'),
      currencyCode: 'UGX',
      digitsAfterDecimal: '0',
      inMultiplesOf: '0',
      nominalAnnualInterestRate: '0',
      interestCompoundingPeriodType: '1',
      interestPostingPeriodType: '4',
      interestCalculationType: '1',
      interestCalculationDaysInYearType: '365',
      accountingRule: '2',
      minRequiredOpeningBalance: '0',
      withdrawalFeeForTransfers: false,
      allowOverdraft: false,
      savingsReferenceAccountId: gl.cash,
      savingsControlAccountId: gl.savings,
      transfersInSuspenseAccountId: gl.savings,
      interestOnSavingsAccountId: gl.expense,
      incomeFromFeeAccountId: gl.income,
      incomeFromPenaltyAccountId: gl.income,
      overdraftPortfolioControlId: gl.cash,
      incomeFromInterestId: gl.income,
      writeOffAccountId: gl.expense,
      locale: 'en',
    }),
  );
  const paymentTypeId = scalarId(
    await native(root, 'POST', 'paymenttypes', {
      name: `${prefix}_cash`,
      description: 'Disposable cash receipt',
      isCashPayment: true,
      position: '1',
    }),
  );
  stage = 'configured disposable loan product';
  const loanProduct = scalarId(
    await native(root, 'POST', 'loanproducts', {
      name: `${prefix}_loan`,
      shortName: randomBytes(2).toString('hex'),
      currencyCode: 'UGX',
      digitsAfterDecimal: '0',
      inMultiplesOf: '0',
      principal: '100000',
      numberOfRepayments: '1',
      repaymentEvery: '1',
      repaymentFrequencyType: '2',
      interestRatePerPeriod: '1',
      interestRateFrequencyType: '2',
      amortizationType: '1',
      interestType: '1',
      interestCalculationPeriodType: '1',
      transactionProcessingStrategyCode: 'mifos-standard-strategy',
      daysInMonthType: '1',
      daysInYearType: '1',
      isInterestRecalculationEnabled: false,
      accountingRule: '2',
      locale: 'en',
      fundSourceAccountId: gl.cash,
      loanPortfolioAccountId: gl.loanPortfolio,
      transfersInSuspenseAccountId: gl.loanSuspense,
      interestOnLoanAccountId: gl.income,
      incomeFromFeeAccountId: gl.income,
      incomeFromPenaltyAccountId: gl.income,
      incomeFromRecoveryAccountId: gl.income,
      writeOffAccountId: gl.expense,
      overpaymentLiabilityAccountId: gl.savings,
      goodwillCreditAccountId: gl.expense,
      chargeOffExpenseAccountId: gl.expense,
      chargeOffFraudExpenseAccountId: gl.expense,
      incomeFromChargeOffInterestAccountId: gl.income,
      incomeFromChargeOffFeesAccountId: gl.income,
      incomeFromChargeOffPenaltyAccountId: gl.income,
      incomeFromGoodwillCreditInterestAccountId: gl.income,
      incomeFromGoodwillCreditFeesAccountId: gl.income,
      incomeFromGoodwillCreditPenaltyAccountId: gl.income,
    }),
  );
  stage = 'configured disposable share product';
  const shareProduct = scalarId(
    await native(root, 'POST', 'products/share', {
      name: `${prefix}_shares`,
      shortName: randomBytes(2).toString('hex'),
      description: 'Disposable share and dividend proof',
      currencyCode: 'UGX',
      digitsAfterDecimal: '0',
      inMultiplesOf: '0',
      totalShares: '1000',
      sharesIssued: '1000',
      unitPrice: '1000',
      minimumShares: '1',
      nominalShares: '10',
      maximumShares: '100',
      allowDividendCalculationForInactiveClients: false,
      minimumActivePeriodForDividends: '1',
      minimumactiveperiodFrequencyType: '0',
      lockinPeriodFrequency: '1',
      lockinPeriodFrequencyType: '0',
      accountingRule: '2',
      shareReferenceId: gl.cash,
      shareSuspenseId: gl.savings,
      shareEquityId: gl.equity,
      incomeFromFeeAccountId: gl.income,
      locale: 'en',
    }),
  );
  stage = 'verified Yapesa staff mapping';
  await login('root', 'MEETING_ADMIN');
  await login('maker', 'MEETING_SECRETARY');
  await login('checker', 'MEETING_TREASURER');
  org = (
    await setup('create', {
      name: 'Disposable native SACCO',
      country: 'UG',
      currency: 'UGX',
      zone: 'Africa/Kampala',
      instance: 'local_sacco',
      tenant: 'default',
    })
  ).id;
  for (const [label, actor] of [
    ['maker', maker],
    ['checker', checker],
  ]) {
    const session = await ok(label, 'GET', '/api/session'),
      person = session.user.person_id;
    await setup('role', { org, person, role: 'manager', enabled: true });
    await ok('root', 'POST', `/api/admin/saccos/${org}/identities`, {
      request_id: v7(),
      device_id: v7(),
      person,
      user: actor.userId,
      username: actor.credentials.username,
      reason: 'Match the unique disposable staff identity',
    });
    await ok(label, 'POST', `/api/saccos/${org}/connect`, {
      ...actor.credentials,
      device_id: v7(),
    });
  }
  stage = 'native maker checker controls';
  await native(root, 'PUT', `configurations/${oldConfiguration.id}`, {
    enabled: true,
  });
  await native(root, 'PUT', 'permissions', {
    permissions: Object.fromEntries(
      actions.map((code) => [code, !independent.has(code)]),
    ),
  });
  let activeLenderBorrower;
  stage = 'native lender borrower enrollment and independent review';
  await requireBorrowerChecker((method, path, body) =>
    native(maker.client, method, path, body),
  );
  for (const decision of ['approve', 'reject']) {
    const request = v7();
    const body = borrowerCommand(
      {
        request_id: request,
        first_name: 'Disposable',
        last_name:
          decision === 'approve' ? 'LenderBorrower' : 'DeclinedBorrower',
        enrollment_date: start,
        ...(decision === 'approve' ? { mobile_number: '+256700000001' } : {}),
      },
      office,
    );
    const submitted = await native(
      maker.client,
      'POST',
      'clients',
      body,
      request,
    );
    assert(submitted.commandId);
    assert.equal(
      submitted.resourceId ?? null,
      null,
      'No borrower created before independent approval',
    );
    const waiting = await native(
      checker.client,
      'GET',
      'makercheckers?includeJson=true',
    );
    const audit = waiting.find((entry) => entry.id === submitted.commandId);
    const receipt = {
      request_id: request,
      body_hash: createHash('sha256').update(canonical(body)).digest('hex'),
    };
    assert.deepEqual(borrowerReview(receipt, audit, office), {
      first_name: body.firstname,
      last_name: body.lastname,
      enrollment_date: start,
      mobile_number: body.mobileNo ?? null,
      review_hash: receipt.body_hash,
    });
    assert.equal(borrowerReview(receipt, audit, '99999'), null);
    const outcome = await native(
      checker.client,
      'POST',
      `makercheckers/${submitted.commandId}?command=${decision}`,
      {},
      v7(),
    );
    if (decision === 'approve') {
      const borrower = await native(
        checker.client,
        'GET',
        `clients/${outcome.resourceId}`,
      );
      assert.equal(borrower.externalId, body.externalId);
      assert.equal(borrower.officeId, office);
      assert.equal(borrower.active, false);
      stage = 'native lender borrower activation and independent review';
      const activationRequest = v7();
      const command = activationCommand(start);
      const borrowerId = borrower.id;
      const readBorrower = (method, path) =>
        native(checker.client, method, path);
      const activationReceipt = {
        activation_of: request,
        borrower_id: borrowerId,
        body_hash: createHash('sha256')
          .update(canonical(command))
          .digest('hex'),
      };
      await requireBorrowerChecker(
        (method, path) => native(maker.client, method, path),
        'ACTIVATE_CLIENT',
      );
      const pending = await native(
        maker.client,
        'POST',
        `clients/${borrowerId}?command=activate`,
        command,
        activationRequest,
      );
      await verifyActivationBorrower(
        readBorrower,
        request,
        borrowerId,
        office,
        false,
      );
      const inbox = await native(
        checker.client,
        'GET',
        'makercheckers?includeJson=true',
      );
      const entry = inbox.find((row) => row.id === pending.commandId);
      assert.deepEqual(activationReview(activationReceipt, entry), {
        activation_date: start,
        review_hash: activationReceipt.body_hash,
      });
      assert.equal(
        activationReview({ ...activationReceipt, borrower_id: '99999' }, entry),
        null,
      );
      await native(
        checker.client,
        'POST',
        `makercheckers/${pending.commandId}?command=approve`,
        {},
        v7(),
      );
      await verifyActivationBorrower(
        readBorrower,
        request,
        borrowerId,
        office,
        true,
      );
      activeLenderBorrower = { enrollment: request, id: borrowerId };
    } else {
      assert.equal(outcome.commandId, submitted.commandId);
      const rejected = await native(
        checker.client,
        'GET',
        `clients?externalId=${body.externalId}&limit=1`,
      );
      assert.equal(rejected.pageItems.length, 0);
    }
  }
  stage = 'member lifecycle';
  const clientId = await execute('member.create', {
    officeId: office,
    firstname: 'Local',
    lastname: 'SaccoMember',
    submittedOnDate: start,
  });
  assert(clientId);
  const memberRecord = () =>
    ok('maker', 'GET', `/api/saccos/${org}/records/members?record=${clientId}`);
  const pendingMember = await memberRecord();
  assert.equal(pendingMember.id, clientId);
  assert.equal(pendingMember.active, false);
  assert.equal(pendingMember.status.code, 'clientStatusType.pending');
  const memberActivation = await submit(
    'member.activate',
    { activationDate: start },
    clientId,
  );
  assert.equal((await memberRecord()).active, false);
  await check(memberActivation);
  assert.equal((await memberRecord()).active, true);
  stage = 'savings lifecycle';
  const savingsId = await execute('savings.apply', {
    clientId,
    productId: product,
    submittedOnDate: start,
  });
  assert(savingsId);
  await execute('savings.approve', { approvedOnDate: start }, savingsId);
  await execute('savings.activate', { activatedOnDate: start }, savingsId);
  const balance = async () =>
    fineractMinor(
      (
        await native(
          maker.client,
          'GET',
          `savingsaccounts/${savingsId}?associations=all`,
        )
      ).summary.accountBalance,
      0,
    );
  assert.equal(await balance(), '0');
  stage = 'pending cash and duplicate protection';
  const depositCommand = {
    request_id: v7(),
    operation: 'savings.deposit',
    record: savingsId,
    values: {
      transactionDate: today,
      transactionAmount: '100000',
      paymentTypeId,
    },
  };
  await native(root, 'PUT', `configurations/${oldConfiguration.id}`, {
    enabled: false,
  });
  try {
    const denied = await call(
      'maker',
      'POST',
      `/api/saccos/${org}/commands`,
      depositCommand,
    );
    assert.equal(
      denied.statusCode,
      409,
      'Disabled approval controls must refuse before admission',
    );
    const receiptDb = new pg.Client({
      connectionString: process.env.TEST_DB_URL,
    });
    await receiptDb.connect();
    try {
      assert.equal(
        (
          await receiptDb.query(
            'select count(*)::text n from private.fineract_command where request_id=$1',
            [depositCommand.request_id],
          )
        ).rows[0].n,
        '0',
      );
    } finally {
      await receiptDb.end();
    }
    assert.equal(await balance(), '0');
  } finally {
    await native(root, 'PUT', `configurations/${oldConfiguration.id}`, {
      enabled: true,
    });
  }
  const deposit = {
    command: depositCommand,
    result: await ok(
      'maker',
      'POST',
      `/api/saccos/${org}/commands`,
      depositCommand,
    ),
  };
  assert.equal(deposit.result.status, 'succeeded');
  assert(deposit.result.result.command_id);
  assert.equal(
    await balance(),
    '0',
    'A pending deposit must not change the account balance',
  );
  const replay = await ok(
    'maker',
    'POST',
    `/api/saccos/${org}/commands`,
    deposit.command,
  );
  assert.deepEqual(replay, deposit.result);
  const depositTransaction = await check(deposit);
  assert.equal(await balance(), '100000');
  await native(root, 'PUT', `configurations/${oldConfiguration.id}`, {
    enabled: false,
  });
  try {
    assert.deepEqual(
      await ok('maker', 'POST', `/api/saccos/${org}/commands`, deposit.command),
      deposit.result,
      'Completed request replay must not depend on changed native approval configuration',
    );
  } finally {
    await native(root, 'PUT', `configurations/${oldConfiguration.id}`, {
      enabled: true,
    });
  }
  assert.equal(await balance(), '100000', 'A replay must not duplicate cash');
  stage = 'cash withdrawal';
  await execute(
    'savings.withdraw',
    { transactionDate: today, transactionAmount: '25000', paymentTypeId },
    savingsId,
  );
  assert.equal(await balance(), '75000');
  stage = 'native loan schedule and lifecycle';
  const terms = {
    clientId,
    productId: loanProduct,
    principal: '100000',
    loanTermFrequency: '1',
    loanTermFrequencyType: '2',
    numberOfRepayments: '1',
    repaymentEvery: '1',
    repaymentFrequencyType: '2',
    interestRatePerPeriod: '1',
    amortizationType: '1',
    interestType: '1',
    interestCalculationPeriodType: '1',
    transactionProcessingStrategyCode: 'mifos-standard-strategy',
    expectedDisbursementDate: start,
    submittedOnDate: start,
  };
  const quote = await ok('maker', 'POST', `/api/saccos/${org}/commands`, {
    request_id: v7(),
    operation: 'loan.quote',
    values: terms,
  });
  assert.equal(quote.status, 'preview');
  const loanId = await execute('loan.apply', terms);
  const loan = () =>
    native(maker.client, 'GET', `loans/${loanId}?associations=all`);
  assert.equal((await loan()).status.pendingApproval, true);
  await execute('loan.approve', { approvedOnDate: start }, loanId);
  const disburse = await submit(
    'loan.disburse',
    { actualDisbursementDate: start, paymentTypeId },
    loanId,
  );
  assert.equal(
    (await loan()).status.waitingForDisbursal,
    true,
    'Pending disbursement must not move money',
  );
  await check(disburse);
  const activeLoan = await loan();
  assert.equal(activeLoan.status.active, true);
  assert.equal(
    fineractMinor(activeLoan.summary.principalOutstanding, 0),
    '100000',
  );
  assert.equal(fineractMinor(activeLoan.summary.interestCharged, 0), '1000');
  const repayment = await submit(
    'loan.repay',
    {
      transactionDate: today,
      transactionAmount: '101000',
      paymentTypeId,
    },
    loanId,
  );
  assert.equal(
    fineractMinor((await loan()).summary.principalOutstanding, 0),
    '100000',
  );
  const repaymentTransaction = await check(repayment);
  const settled = await loan();
  assert.equal(fineractMinor(settled.summary.totalOutstanding, 0), '0');
  assert.equal(settled.status.closedObligationsMet, true);
  await ok('maker', 'POST', `/api/saccos/${org}/commands`, repayment.command);
  assert.equal(
    fineractMinor((await loan()).summary.totalRepayment, 0),
    '101000',
    'Replayed repayment must not duplicate cash',
  );
  stage = 'native share lifecycle';
  const shareId = await execute('share.apply', {
    clientId,
    productId: shareProduct,
    savingsAccountId: savingsId,
    submittedDate: start,
    applicationDate: start,
    requestedShares: '10',
  });
  await execute('share.approve', { approvedDate: start }, shareId);
  await execute('share.activate', { activatedDate: start }, shareId);
  const share = await native(maker.client, 'GET', `accounts/share/${shareId}`);
  assert.equal(share.status.code, 'shareAccountStatusType.active');
  assert.equal(share.summary.totalApprovedShares, '10');
  stage = 'native dividend allocation and approval';
  const dividend = await submit(
    'dividend.declare',
    {
      dividendPeriodStartDate: start,
      dividendPeriodEndDate: iso(-1),
      dividendAmount: '1000',
    },
    shareProduct,
  );
  await check(dividend);
  const payouts = () =>
    native(root, 'GET', `shareproduct/${shareProduct}/dividend`);
  const declared = (await payouts()).pageItems;
  assert.equal(declared.length, 1);
  assert.equal(fineractMinor(declared[0].amount, 0), '1000');
  const dividendId = declared[0].id;
  const detail = await native(
    root,
    'GET',
    `shareproduct/${shareProduct}/dividend/${dividendId}`,
  );
  assert.equal(detail.pageItems.length, 1);
  assert.equal(fineractMinor(detail.pageItems[0].amount, 0), '1000');
  const beforeDividend = BigInt(await balance());
  const approval = await submit(
    'dividend.approve',
    {},
    shareProduct,
    dividendId,
  );
  assert.equal(
    BigInt(await balance()),
    beforeDividend,
    'Pending dividend approval must not credit savings',
  );
  await check(approval);
  assert.equal(
    (await payouts()).pageItems[0].status.code,
    'shareAccountDividendStatusType.approved',
  );
  assert.equal(BigInt(await balance()), beforeDividend);
  await ok('maker', 'POST', `/api/saccos/${org}/commands`, approval.command);
  assert.equal(
    BigInt(await balance()),
    beforeDividend,
    'A replay must not duplicate dividend credit',
  );
  stage = 'native dividend posting and repeated-job reconciliation';
  await runDividendPosting();
  const posted = await native(
    root,
    'GET',
    `shareproduct/${shareProduct}/dividend/${dividendId}`,
  );
  assert.equal(posted.pageItems.length, 1);
  assert.equal(
    posted.pageItems[0].status.code,
    'shareAccountDividendStatusType.posted',
  );
  const creditId = posted.pageItems[0].savingsTransactionId;
  assert.match(creditId, /^[1-9]\d*$/);
  assert.equal(BigInt(await balance()), beforeDividend + 1000n);
  const credit = await native(
    maker.client,
    'GET',
    `savingsaccounts/${savingsId}/transactions/${creditId}`,
  );
  assert.equal(fineractMinor(credit.amount, 0), '1000');
  assert.equal(credit.reversed, false);
  const visible = await ok(
    'maker',
    'GET',
    `/api/saccos/${org}/records/dividends?product=${shareProduct}&record=${dividendId}`,
  );
  assert.equal(visible.pageItems[0].savingsTransactionId, creditId);
  assert.equal(
    visible.pageItems[0].status.code,
    'shareAccountDividendStatusType.posted',
  );
  const visiblePayouts = await ok(
    'maker',
    'GET',
    `/api/saccos/${org}/records/dividends?product=${shareProduct}`,
  );
  assert.equal(visiblePayouts.pageItems[0].id, dividendId);
  assert.equal(
    (
      await call(
        'maker',
        'GET',
        `/api/saccos/${org}/records/dividends?product=999999999&record=${dividendId}`,
      )
    ).statusCode,
    404,
  );
  assert.equal(
    (await call('maker', 'GET', `/api/saccos/${org}/records/dividends`))
      .statusCode,
    400,
  );
  assert.equal(
    (
      await call(
        'maker',
        'GET',
        `/api/saccos/${org}/records/dividends?product=..`,
      )
    ).statusCode,
    400,
  );
  await runDividendPosting();
  assert.equal(
    BigInt(await balance()),
    beforeDividend + 1000n,
    'A repeated completed posting job must not credit a dividend twice',
  );
  stage = 'native journal reconciliation';
  const entries = await native(
    root,
    'GET',
    `journalentries?officeId=${office}&fromDate=${start}&toDate=${today}&dateFormat=yyyy-MM-dd&locale=en&limit=200&offset=0`,
  );
  assert(
    BigInt(entries.totalFilteredRecords) <= 200n,
    'No truncated reconciliation',
  );
  const scoped = entries.pageItems.filter((e) =>
    Object.values(gl).includes(e.glAccountId),
  );
  assert(scoped.length >= 4);
  const totals = new Map();
  for (const entry of scoped) {
    const sum = totals.get(entry.transactionId) ?? 0n;
    const amount = BigInt(fineractMinor(entry.amount, 0));
    const debit = entry.entryType.value.toUpperCase() === 'DEBIT';
    totals.set(entry.transactionId, sum + (debit ? amount : -amount));
  }
  for (const sum of totals.values())
    assert.equal(sum, 0n, 'Every native transaction must balance');
  const audit = await native(
    root,
    'GET',
    `audits/${deposit.result.result.command_id}`,
  );
  assert.equal(
    audit.maker,
    maker.credentials.username,
    'Native audit must identify the actual maker',
  );
  assert.equal(
    audit.checker,
    checker.credentials.username,
    'Native audit must identify the actual checker',
  );
  stage = 'lost native response and independent reconciliation';
  const interrupted = {
    request_id: v7(),
    operation: 'savings.deposit',
    record: savingsId,
    values: { transactionDate: today, transactionAmount: '3', paymentTypeId },
  };
  const originalRequest = Fineract.prototype.request;
  let lostCommand,
    attemptedDispatches = 0;
  const beforeLoss = BigInt(await balance());
  Fineract.prototype.request = async function (method, path, body, requestId) {
    const response = await originalRequest.call(
      this,
      method,
      path,
      body,
      requestId,
    );
    if (requestId === interrupted.request_id && method === 'POST') {
      attemptedDispatches++;
      lostCommand = response.commandId;
      throw new ApiError(503, 'FINERACT_OUTCOME_UNCERTAIN');
    }
    return response;
  };
  try {
    const lost = await call(
      'maker',
      'POST',
      `/api/saccos/${org}/commands`,
      interrupted,
    );
    assert.equal(lost.statusCode, 503);
    assert.equal(lost.json().error, 'FINERACT_OUTCOME_UNCERTAIN');
    assert.equal(
      (await call('maker', 'POST', `/api/saccos/${org}/commands`, interrupted))
        .statusCode,
      409,
    );
    assert.equal(
      attemptedDispatches,
      1,
      'An uncertain reference must never dispatch again',
    );
  } finally {
    Fineract.prototype.request = originalRequest;
  }
  assert(lostCommand);
  assert.equal(
    BigInt(await balance()),
    beforeLoss,
    'Lost response does not bypass native approval',
  );
  assert.equal(
    (
      await call(
        'checker',
        'GET',
        `/api/saccos/${org}/reports/${recoveryReport.id}`,
      )
    ).statusCode,
    403,
    'Recovery metadata must not be directly exposed as an accounting report',
  );
  assert(
    !(await ok('checker', 'GET', `/api/saccos/${org}/records/reports`)).some(
      (row) => row.reportName === pendingApprovalReport.name,
    ),
  );
  const recovered = (await queue()).find((row) => row.id === lostCommand);
  assert.equal(
    recovered?.recovered,
    true,
    'The gateway must recover the original native queue item',
  );
  assert.equal(recovered.can_check, true);
  assert.equal(recovered.values.transactionAmount, '3');
  const recoverDecision = {
    request_id: v7(),
    operation: 'checker.approve',
    record: lostCommand,
    review_hash: recovered.review_hash,
    values: {},
  };
  const self = await call(
    'maker',
    'POST',
    `/api/saccos/${org}/commands`,
    recoverDecision,
  );
  assert(
    [403, 409].includes(self.statusCode),
    'Recovery must preserve independent review',
  );
  const changed = await call('checker', 'POST', `/api/saccos/${org}/commands`, {
    ...recoverDecision,
    review_hash: '0'.repeat(64),
  });
  assert.equal(changed.statusCode, 409);
  assert.equal(BigInt(await balance()), beforeLoss);
  await ok('checker', 'POST', `/api/saccos/${org}/commands`, recoverDecision);
  assert(!(await queue()).some((row) => row.id === lostCommand));
  assert.equal(BigInt(await balance()), beforeLoss + 3n);
  const rejectCandidate = await submit(
    'savings.deposit',
    { transactionDate: today, transactionAmount: '4', paymentTypeId },
    savingsId,
  );
  const rejectId = rejectCandidate.result.result.command_id;
  const rejectItem = (await queue()).find((row) => row.id === rejectId);
  assert.equal(rejectItem?.can_check, true);
  const rejected = await ok('checker', 'POST', `/api/saccos/${org}/commands`, {
    request_id: v7(),
    operation: 'checker.reject',
    record: rejectId,
    review_hash: rejectItem.review_hash,
    values: {},
  });
  assert.equal(rejected.status, 'succeeded');
  assert.equal(rejected.result.status, 'recorded');
  assert(!(await queue()).some((row) => row.id === rejectId));
  assert.equal(
    BigInt(await balance()),
    beforeLoss + 3n,
    'Rejection must not post any cash',
  );
  const evidence = await ok(
    'maker',
    'GET',
    `/api/saccos/${org}/reconciliation/audits/${lostCommand}`,
  );
  assert.equal(evidence.proof.maker, maker.credentials.username);
  assert.equal(fineractMinor(evidence.command.transactionAmount, 0), '3');
  const reviewId = v7();
  const matched = await ok(
    'maker',
    'POST',
    `/api/saccos/${org}/reconciliation`,
    {
      id: reviewId,
      action: 'prepare',
      kind: 'command',
      request: interrupted.request_id,
      audit: lostCommand,
      evidence_hash: evidence.evidenceHash,
      note: 'Disposable response-loss proof: matching maker, amount and resulting savings credit',
    },
  );
  const decision = {
    id: reviewId,
    action: 'decide',
    audit: lostCommand,
    evidence_hash: evidence.evidenceHash,
    review_hash: matched.review_hash,
    approved: true,
    note: 'Independent disposable native audit and balance verified',
  };
  assert.equal(
    (await call('maker', 'POST', `/api/saccos/${org}/reconciliation`, decision))
      .statusCode,
    403,
  );
  await ok('checker', 'POST', `/api/saccos/${org}/reconciliation`, decision);
  const resolutions = await ok(
    'checker',
    'GET',
    `/api/saccos/${org}/reconciliation`,
  );
  assert.equal(
    resolutions.find((row) => row.id === interrupted.request_id)?.resolved,
    true,
  );
  assert.equal(
    (await call('maker', 'POST', `/api/saccos/${org}/commands`, interrupted))
      .statusCode,
    409,
  );
  assert.equal(
    BigInt(await balance()),
    beforeLoss + 3n,
    'Reconciliation must not create another credit',
  );
  stage = 'native accounting reports through individually authorised Yapesa';
  const overdueLoan = await execute('loan.apply', terms);
  await execute('loan.approve', { approvedOnDate: start }, overdueLoan);
  await execute(
    'loan.disburse',
    { actualDisbursementDate: start, paymentTypeId },
    overdueLoan,
  );
  const reportResults = new Map();
  for (const r of reportDefinitions) {
    const definition = await ok(
      'checker',
      'GET',
      `/api/saccos/${org}/reports/${r.id}`,
    );
    assert.equal(definition.name, r.name);
    const parameters = Object.fromEntries(
      r.template.parameters.map((key) => [
        key,
        key === 'officeId'
          ? office
          : key === 'currencyCode'
            ? 'UGX'
            : key === 'startDate'
              ? start
              : today,
      ]),
    );
    const result = await ok(
      'checker',
      'POST',
      `/api/saccos/${org}/reports/${r.id}/json`,
      { parameters },
    );
    assert.equal(result.report.id, r.id);
    assert(
      result.rows.length > 0,
      'Actual native reports must execute and return financial fixture rows',
    );
    reportResults.set(r.template.key, result);
  }
  const trial = reportResults.get('trial-balance');
  const risk = reportResults.get('portfolio-risk');
  const riskPrincipal = risk.columns.indexOf('principal_at_risk_over_1_day');
  assert(riskPrincipal >= 0);
  assert.equal(fineractMinor(risk.rows[0][riskPrincipal], 0), '100000');
  const due = reportResults.get('collections-due');
  const dueLoan = due.columns.indexOf('loan_reference'),
    duePrincipal = due.columns.indexOf('principal_due');
  assert(dueLoan >= 0 && duePrincipal >= 0);
  const overdueRow = due.rows.find((row) => row[dueLoan] === overdueLoan);
  assert(overdueRow);
  assert.equal(fineractMinor(overdueRow[duePrincipal], 0), '100000');
  const collections = await readLenderCollections(
    checker.client,
    office,
    'UGX',
    ['READ_Yapesa Collections Due'],
  );
  const collection = collections.rows.find((row) => row.loan === overdueLoan);
  assert(collection);
  assert.equal(collection.principal, '100000');
  assert.equal(collection.interest, '1000');
  assert.equal(collection.total, '101000');
  assert.equal(collection.overdue, true);

  const debitIndex = trial.columns.indexOf('debit_balance'),
    creditIndex = trial.columns.indexOf('credit_balance');
  assert(debitIndex >= 0 && creditIndex >= 0);
  const trialDebit = trial.rows.reduce(
    (sum, row) => sum + BigInt(fineractMinor(row[debitIndex], 0)),
    0n,
  );
  const trialCredit = trial.rows.reduce(
    (sum, row) => sum + BigInt(fineractMinor(row[creditIndex], 0)),
    0n,
  );
  assert(trialDebit > 0n);
  assert.equal(trialDebit, trialCredit);
  const income = reportResults.get('income-statement');
  const surplus = income.rows.find((row) => row[0] === 'Surplus / deficit');
  assert.equal(
    fineractMinor(surplus[1], 0),
    '1000',
    'Native loan interest is reflected in the income statement',
  );
  const sheet = reportResults.get('balance-sheet');
  assert.equal(
    fineractMinor(sheet.rows.find((row) => row[0] === 'Balance check')[1], 0),
    '0',
  );
  // Decode the actual native statements using the same exact dashboard reader.
  assert.equal(boardBalanced(sheet), true);
  assert.equal(
    boardMetrics('income', income).find((m) => m.key === 'surplus').value,
    surplus[1],
  );
  assert.equal(
    boardMetrics('risk', risk).find((m) => m.key === 'risk1').value,
    risk.rows[0][riskPrincipal],
  );
  const pdfReport = reportDefinitions.find(
    (r) => r.template.key === 'trial-balance',
  );
  assert(pdfReport);
  const pdf = await call(
    'checker',
    'POST',
    `/api/saccos/${org}/reports/${pdfReport.id}/pdf`,
    { parameters: { officeId: office, currencyCode: 'UGX', asOfDate: today } },
  );
  assert.equal(pdf.statusCode, 200);
  assert.equal(pdf.rawPayload.subarray(0, 5).toString(), '%PDF-');
  const checkerPerson = (await ok('checker', 'GET', '/api/session')).user
    .person_id;
  await setup('role', {
    org,
    person: checkerPerson,
    role: 'loan_officer',
    enabled: true,
  });
  await setup('role', {
    org,
    person: checkerPerson,
    role: 'manager',
    enabled: false,
  });
  const portfolioReport = reportDefinitions.find(
    (r) => r.template.key === 'portfolio-risk',
  );
  assert(portfolioReport);
  await ok(
    'checker',
    'POST',
    `/api/saccos/${org}/reports/${portfolioReport.id}/json`,
    { parameters: { officeId: office, currencyCode: 'UGX' } },
  );
  assert.equal(
    (await call('checker', 'GET', `/api/saccos/${org}/reports/${pdfReport.id}`))
      .statusCode,
    403,
    'Loan officers must not gain accounting report access from native permissions alone',
  );
  const officerReports = await ok(
    'checker',
    'GET',
    `/api/saccos/${org}/records/reports`,
  );
  assert(officerReports.length >= 2);
  assert(officerReports.every((r) => r.reportCategory === 'Loans'));
  await setup('role', {
    org,
    person: checkerPerson,
    role: 'manager',
    enabled: true,
  });
  await setup('role', {
    org,
    person: checkerPerson,
    role: 'loan_officer',
    enabled: false,
  });
  stage = 'staff loan reschedule request, review and execution';
  const overduePath = `loans/${overdueLoan}?associations=repaymentSchedule`;
  const overdueBefore = await native(maker.client, 'GET', overduePath);
  const firstDue = (data) =>
    data.repaymentSchedule.periods
      .find((row) => row.period === '1')
      .dueDate.map((part) => String(part).padStart(2, '0'))
      .join('-');
  const rawReasons =
    (
      await ok(
        'maker',
        'GET',
        `/api/saccos/${org}/records/loan-reschedules?template=true`,
      )
    ).rescheduleReasons ?? [];
  let rescheduleReasonId = rawReasons[0]?.id;
  if (!rescheduleReasonId) {
    const group = (await native(root, 'GET', 'codes')).find(
      (row) => row.name === 'LoanRescheduleReason',
    );
    assert(group);
    const path = `codes/${group.id}/codevalues`;
    const label = `${prefix}_reschedule_reason`;
    await native(root, 'POST', path, {
      name: label,
      position: '1',
      isActive: true,
    });
    rescheduleReasonId = (await native(root, 'GET', path)).find(
      (row) => row.name === label,
    )?.id;
  }
  assert.match(rescheduleReasonId ?? '', /^\d+$/);
  const rescheduleValues = {
    loanId: overdueLoan,
    rescheduleFromDate: firstDue(overdueBefore),
    adjustedDueDate: iso(15),
    submittedOnDate: today,
    rescheduleReasonId,
    rescheduleReasonComment: 'Disposable pilot rescheduling proof',
  };
  const readRequests = async () =>
    ok(
      'maker',
      'GET',
      `/api/saccos/${org}/records/loan-reschedules?search=${overdueLoan}`,
    );
  assert.deepEqual(await readRequests(), []);
  const requestReschedule = await submit(
    'loan.reschedule.request',
    rescheduleValues,
  );
  assert.deepEqual(
    await ok(
      'maker',
      'POST',
      `/api/saccos/${org}/commands`,
      requestReschedule.command,
    ),
    requestReschedule.result,
  );
  const scheduleRequests = await readRequests();
  assert.equal(scheduleRequests.length, 1);
  const scheduleId = scheduleRequests[0].id;
  assert.equal(scheduleId, requestReschedule.result.result.resource_id);
  assert.equal(
    firstDue(await native(maker.client, 'GET', overduePath)),
    firstDue(overdueBefore),
  );
  const approveReschedule = await submit(
    'loan.reschedule.approve',
    { approvedOnDate: today },
    scheduleId,
  );
  assert.equal(
    firstDue(await native(maker.client, 'GET', overduePath)),
    firstDue(overdueBefore),
  );
  await check(approveReschedule, async () => {
    assert.equal(
      firstDue(await native(maker.client, 'GET', overduePath)),
      firstDue(overdueBefore),
    );
  });
  const rescheduledLoan = await native(maker.client, 'GET', overduePath);
  assert.equal(firstDue(rescheduledLoan), rescheduleValues.adjustedDueDate);
  assert.equal(
    rescheduledLoan.summary.totalOutstanding,
    overdueBefore.summary.totalOutstanding,
  );
  await ok(
    'maker',
    'POST',
    `/api/saccos/${org}/commands`,
    approveReschedule.command,
  );
  stage = 'native teller allocations, own drawer scope and settlement';
  const tellerId = await execute('teller.create', {
    officeId: office,
    name: `${prefix} teller`,
    startDate: start,
    endDate: today,
    status: '300',
  });
  const cashierReceipt = await execute(
    'cashier.assign',
    {
      staffId: maker.staffId,
      startDate: today,
      endDate: today,
      isFullDay: 'true',
    },
    tellerId,
  );
  const otherCashierReceipt = await execute(
    'cashier.assign',
    {
      staffId: checker.staffId,
      startDate: today,
      endDate: today,
      isFullDay: 'true',
    },
    tellerId,
  );
  stage = 'native cashier assignment references and staff ownership';
  const actualAssignments = await ok(
    'maker',
    'GET',
    `/api/saccos/${org}/tellers/${tellerId}/cashiers`,
  );
  const cashierFor = (
    staff,
    receipt,
    assignments = actualAssignments.cashiers,
  ) => {
    const matching = assignments.filter((row) => row.staffId === staff);
    assert.equal(
      matching.length,
      1,
      'Exactly one native assignment per fixture staff member is required',
    );
    assert.match(
      matching[0].id,
      /^[1-9]\d{0,18}$/,
      'Native cashier reference required',
    );
    if (receipt !== undefined && receipt !== null)
      assert.equal(
        receipt,
        matching[0].id,
        'Returned child reference must match the actual native assignment',
      );
    return matching[0].id;
  };
  const cashierId = cashierFor(maker.staffId, cashierReceipt),
    otherCashierId = cashierFor(checker.staffId, otherCashierReceipt);
  stage = 'native teller allocations, own drawer scope and settlement';
  // Link native employees only after their cashier assignments exist. The
  // engine requires a current cash assignment for linked staff cash commands.
  await native(root, 'PUT', `users/${maker.userId}`, {
    staffId: maker.staffId,
  });
  await native(root, 'PUT', `users/${checker.userId}`, {
    staffId: checker.staffId,
  });
  stage =
    'native original-maker custody evidence, distinct from transaction creator';
  const custody = async (
    source,
    transaction,
    drawer = cashierId,
    parent = tellerId,
  ) => {
    const underlying = Fineract.prototype.request;
    Fineract.prototype.request = async function (method, path, body, key) {
      try {
        return await underlying.call(this, method, path, body, key);
      } catch (error) {
        console.error(
          JSON.stringify({
            proof: 'disposable-custody-read-failure',
            method,
            path: path.split('?')[0],
            code: error.code ?? 'FAILED',
          }),
        );
        throw error;
      }
    };
    try {
      return await ok(
        'checker',
        'GET',
        `/api/saccos/${org}/tellers/${parent}/cashiers/${drawer}/custody/${source}/${transaction}`,
      );
    } finally {
      Fineract.prototype.request = underlying;
    }
  };
  const depositCustody = await custody('savings', depositTransaction);
  assert.equal(depositCustody.maker, maker.userId);
  assert.equal(depositCustody.checker, checker.userId);
  assert.equal(depositCustody.transaction_creator, checker.userId);
  assert.equal(depositCustody.maker_staff, maker.staffId);
  assert.equal(depositCustody.belongs_to_drawer, true);
  assert.equal(
    depositCustody.admission_status,
    'unavailable',
    'Earlier unassigned cash must not be backfilled from current identity',
  );
  assert.equal(depositCustody.closed, false);
  assert.equal(fineractMinor(depositCustody.amount, 0), '100000');
  const checkerDrawer = await custody(
    'savings',
    depositTransaction,
    otherCashierId,
  );
  assert.equal(
    checkerDrawer.belongs_to_drawer,
    false,
    'A checker-created native row is not proof of physical custody in the checker drawer',
  );
  assert.equal(checkerDrawer.maker, maker.userId);
  const repaymentCustody = await custody('loan', repaymentTransaction);
  assert.equal(repaymentCustody.action, 'REPAYMENT');
  assert.equal(repaymentCustody.account, loanId);
  assert.equal(repaymentCustody.belongs_to_drawer, true);
  const historicalTeller = await execute('teller.create', {
    officeId: office,
    name: `${prefix} history`,
    startDate: start,
    endDate: start,
    status: '300',
  });
  const historicalReceipt = await execute(
    'cashier.assign',
    {
      staffId: maker.staffId,
      startDate: start,
      endDate: start,
      isFullDay: 'true',
    },
    historicalTeller,
  );
  const historicalDay = start.replaceAll('-', '');
  const historicalAssignments = await native(
    maker.client,
    'GET',
    `tellers/${historicalTeller}/cashiers?fromdate=${historicalDay}&todate=${historicalDay}`,
  );
  const historicalCashier = cashierFor(
    maker.staffId,
    historicalReceipt,
    historicalAssignments.cashiers,
  );
  const disbursementTransaction = activeLoan.transactions.find(
    (t) => t.type.id === '1',
  )?.id;
  assert.match(disbursementTransaction, /^[1-9]\d*$/);
  const disbursementCustody = await custody(
    'loan',
    disbursementTransaction,
    historicalCashier,
    historicalTeller,
  );
  assert.equal(disbursementCustody.action, 'DISBURSE');
  assert.equal(disbursementCustody.account, loanId);
  assert.equal(disbursementCustody.transaction, disbursementTransaction);
  assert.equal(fineractMinor(disbursementCustody.amount, 0), '100000');
  assert.equal(
    (
      await call(
        'checker',
        'GET',
        `/api/saccos/${org}/tellers/${tellerId}/cashiers/${cashierId}/custody/loan/${disbursementTransaction}`,
      )
    ).statusCode,
    409,
    'A movement outside the selected assignment dates is not attributed to that drawer',
  );
  stage = 'native teller allocations, own drawer scope and settlement';
  const cashSummary = async () =>
    ok(
      'maker',
      'GET',
      `/api/saccos/${org}/tellers/${tellerId}/cashiers?cashier=${cashierId}&currency=UGX`,
    );
  const beforeAllocation = BigInt(
    fineractMinor((await cashSummary()).netCash, 0),
  );
  const allocation = await submit(
    'cashier.allocate',
    {
      currencyCode: 'UGX',
      txnDate: today,
      txnAmount: '100',
      txnNote: 'Disposable physical cashier allocation',
    },
    tellerId,
    cashierId,
  );
  assert.equal(
    BigInt(fineractMinor((await cashSummary()).netCash, 0)),
    beforeAllocation,
    'Pending allocation must not affect drawer cash',
  );
  await check(allocation);
  assert.equal(
    BigInt(fineractMinor((await cashSummary()).netCash, 0)),
    beforeAllocation + 100n,
  );
  await ok('maker', 'POST', `/api/saccos/${org}/commands`, allocation.command);
  assert.equal(
    BigInt(fineractMinor((await cashSummary()).netCash, 0)),
    beforeAllocation + 100n,
    'Allocation replay must not duplicate drawer cash',
  );
  stage = 'individual member self-service and native client isolation';
  await ok('member', 'POST', '/api/auth/login', {
    phone: process.env.TEST_MEETING_MEMBER_PHONE,
    pin: process.env.TEST_PIN,
  });
  const memberSession = await ok('member', 'GET', '/api/session');
  assert.equal(
    memberSession.user.requires_mfa,
    false,
    'A member must retain the approved phone/PIN sign-in flow',
  );
  assert.deepEqual(await ok('member', 'GET', '/api/member/institutions'), []);
  const candidate = await ok(
    'maker',
    'POST',
    `/api/saccos/${org}/member-candidate`,
    { phone: process.env.TEST_MEETING_MEMBER_PHONE },
  );
  assert(
    candidate,
    'A verified phone account must be discoverable by its exact E.164 phone',
  );
  assert.equal(candidate.id, memberSession.user.person_id);
  const preview = await ok(
    'maker',
    'GET',
    `/api/saccos/${org}/member-client/${clientId}`,
  );
  const memberProposal = await ok(
    'maker',
    'POST',
    `/api/saccos/${org}/member-access`,
    {
      request_id: v7(),
      person: candidate.id,
      client: clientId,
      reason: 'Synthetic in-person member identity comparison',
      identity_confirmed: true,
      evidence_hash: preview.evidence,
    },
  );
  const bindingUrl = `/api/saccos/${org}/member-access/${memberProposal.id}`;
  const reviewed = await ok('checker', 'GET', bindingUrl);
  assert.equal(reviewed.current_evidence, preview.evidence);
  assert.equal(
    (
      await call('maker', 'POST', bindingUrl, {
        action: 'approve',
        review_hash: reviewed.review_hash,
        reason: 'Self review must fail',
        identity_confirmed: true,
      })
    ).statusCode,
    403,
  );
  await ok('checker', 'POST', bindingUrl, {
    action: 'approve',
    review_hash: reviewed.review_hash,
    reason: 'Independent synthetic identity confirmation',
    identity_confirmed: true,
  });
  await ok('checker', 'POST', bindingUrl, { action: 'activate' });
  await ok('checker', 'POST', bindingUrl, { action: 'activate' });
  assert.equal(
    (await native(root, 'GET', 'users')).filter(
      (u) => u.username === `ym_${memberProposal.id.replaceAll('-', '')}`,
    ).length,
    1,
  );
  const institutions = await ok('member', 'GET', '/api/member/institutions');
  assert.equal(institutions.length, 1);
  assert.equal(institutions[0].id, org);
  const accounts = await ok(
    'member',
    'GET',
    `/api/member/institutions/${org}/records/accounts`,
  );
  assert(accounts.generated);
  assert(accounts.data.savingsAccounts.some((a) => a.id === savingsId));
  const ownSavings = await ok(
    'member',
    'GET',
    `/api/member/institutions/${org}/records/savings?record=${savingsId}`,
  );
  assert.equal(
    fineractMinor(ownSavings.data.summary.accountBalance, 0),
    await balance(),
  );
  const memberPdf = await call(
    'member',
    'GET',
    `/api/member/institutions/${org}/statements/savings/${savingsId}.pdf?from=${start}&to=${today}`,
  );
  assert.equal(memberPdf.statusCode, 200);
  assert.equal(memberPdf.rawPayload.subarray(0, 5).toString(), '%PDF-');
  const ownLoan = await ok(
    'member',
    'GET',
    `/api/member/institutions/${org}/records/loans?record=${loanId}`,
  );
  assert.equal(ownLoan.data.clientId, clientId);
  const ownShares = await ok(
    'member',
    'GET',
    `/api/member/institutions/${org}/records/shares?record=${shareId}`,
  );
  assert.equal(ownShares.data.clientId, clientId);
  assert.equal(
    (
      await call(
        'member',
        'GET',
        `/api/saccos/${org}/tellers/${tellerId}/cashiers/${cashierId}/custody/savings/${depositTransaction}`,
      )
    ).statusCode,
    403,
    'Authenticated institution members cannot inspect staff drawer custody',
  );
  assert(
    !JSON.stringify(ownSavings).includes('base64EncodedAuthenticationKey'),
  );
  assert.equal(
    (
      await call('member', 'POST', `/api/saccos/${org}/commands`, {
        request_id: v7(),
        operation: 'savings.deposit',
        record: savingsId,
        values: {
          transactionDate: today,
          transactionAmount: '1',
          paymentTypeId,
        },
      })
    ).statusCode,
    403,
  );
  const otherClient = await execute('member.create', {
    officeId: office,
    firstname: 'Other',
    lastname: 'SyntheticMember',
    submittedOnDate: start,
  });
  await execute('member.activate', { activationDate: start }, otherClient);
  const otherSavings = await execute('savings.apply', {
    clientId: otherClient,
    productId: product,
    submittedOnDate: start,
  });
  assert(
    [403, 422].includes(
      (
        await call(
          'member',
          'GET',
          `/api/member/institutions/${org}/records/savings?record=${otherSavings}`,
        )
      ).statusCode,
    ),
    'Native self-service must deny another client account',
  );
  stage = 'private member identity evidence and independent KYC review';
  const kycUrl = `/api/member/institutions/${org}/kyc`,
    staffKycUrl = `/api/saccos/${org}/kyc/${clientId}`;
  const documentBytes = Buffer.from(
      '%PDF-1.7\nSynthetic local identity evidence only',
    ),
    uploadIdentity = {
      request_id: v7(),
      category: 'identity_front',
      mime: 'application/pdf',
      content: documentBytes.toString('base64'),
      expires: null,
    };
  assert.equal(
    (
      await call('member', 'POST', kycUrl + '/documents', {
        ...uploadIdentity,
        mime: 'text/html',
      })
    ).statusCode,
    400,
  );
  const identityDocument = await ok(
    'member',
    'POST',
    kycUrl + '/documents',
    uploadIdentity,
  );
  assert.deepEqual(
    await ok('member', 'POST', kycUrl + '/documents', uploadIdentity),
    identityDocument,
  );
  const documentCopy = await ok(
    'checker',
    'GET',
    staffKycUrl + '/documents/' + identityDocument.id,
  );
  assert.deepEqual(Buffer.from(documentCopy.content, 'base64'), documentBytes);
  const identitySubmission = {
    request_id: v7(),
    documents: [identityDocument.id],
    profile: {
      identity_type: 'national_id',
      identity_number: '0000123456789',
      address: 'Synthetic village',
      town: 'Synthetic town',
      country: 'UG',
      next_of_kin: {
        name: 'Synthetic contact',
        phone: '+256700123456',
        relationship: 'Sibling',
        consent: true,
      },
      consent: true,
    },
  };
  const submittedIdentity = await ok(
    'member',
    'POST',
    kycUrl + '/submissions',
    identitySubmission,
  );
  const identityReview = await ok(
    'checker',
    'GET',
    staffKycUrl + '/submissions/' + submittedIdentity.id,
  );
  assert.equal(identityReview.profile.identity_number, '0000123456789');
  assert.equal(identityReview.current_evidence, identityReview.evidence_hash);
  assert.equal(
    (
      await call(
        'checker',
        'POST',
        staffKycUrl + '/submissions/' + submittedIdentity.id + '/review',
        {
          review_hash: identityReview.review_hash,
          approved: true,
          note: 'Explicit comparison required',
          identity_confirmed: false,
        },
      )
    ).statusCode,
    400,
  );
  const reviewIdentity = {
    review_hash: identityReview.review_hash,
    approved: true,
    note: 'Independent synthetic identity and document comparison',
    identity_confirmed: true,
  };
  await ok(
    'checker',
    'POST',
    staffKycUrl + '/submissions/' + submittedIdentity.id + '/review',
    reviewIdentity,
  );
  await ok(
    'checker',
    'POST',
    staffKycUrl + '/submissions/' + submittedIdentity.id + '/review',
    reviewIdentity,
  );
  const ownIdentity = await ok('member', 'GET', kycUrl);
  assert.equal(ownIdentity.documents.length, 1);
  assert.equal(ownIdentity.submissions[0].status, 'reviewed');
  assert(!JSON.stringify(ownIdentity).includes('ciphertext'));
  assert(!JSON.stringify(ownIdentity).includes('0000123456789'));
  const nativeKycUrl =
    staffKycUrl + '/submissions/' + submittedIdentity.id + '/native';
  assert.equal((await ok('checker', 'GET', nativeKycUrl)).status, 'not_sent');
  assert.equal(
    (await call('maker', 'POST', nativeKycUrl, {})).statusCode,
    403,
    'Only the original evidence reviewer may dispatch',
  );
  const syncedIdentity = await ok('checker', 'POST', nativeKycUrl, {});
  assert.equal(syncedIdentity.status, 'confirmed');
  assert.equal(
    (await ok('maker', 'POST', nativeKycUrl, {})).native_id,
    syncedIdentity.native_id,
  );
  const nativeIdentityRows = await native(
    root,
    'GET',
    `datatables/${kycTableName}/${clientId}`,
  );
  assert.equal(
    nativeIdentityRows.filter((r) => r.submission_ref === submittedIdentity.id)
      .length,
    1,
  );
  assert.equal(
    nativeIdentityRows.find((r) => r.submission_ref === submittedIdentity.id)
      .reviewer_user,
    checker.userId,
  );
  assert(!JSON.stringify(nativeIdentityRows).includes('0000123456789'));

  assert.equal(
    (
      await call(
        'checker',
        'GET',
        `/api/saccos/${org}/kyc/${otherClient}/documents/${identityDocument.id}`,
      )
    ).statusCode,
    403,
  );
  stage =
    'closed-client retention policy, independent removal and preserved audit';
  const retentionClient = await execute('member.create', {
    officeId: office,
    firstname: 'Retention',
    lastname: 'Synthetic',
    submittedOnDate: start,
  });
  await execute('member.activate', { activationDate: start }, retentionClient);
  const retentionKycUrl = `/api/saccos/${org}/kyc/${retentionClient}`;
  const retentionDocument = await ok(
    'maker',
    'POST',
    retentionKycUrl + '/documents',
    { ...uploadIdentity, request_id: v7() },
  );
  const retentionSubmission = await ok(
    'maker',
    'POST',
    retentionKycUrl + '/submissions',
    {
      ...identitySubmission,
      request_id: v7(),
      documents: [retentionDocument.id],
    },
  );
  const retentionIdentityReview = await ok(
    'checker',
    'GET',
    retentionKycUrl + '/submissions/' + retentionSubmission.id,
  );
  await ok(
    'checker',
    'POST',
    retentionKycUrl + '/submissions/' + retentionSubmission.id + '/review',
    { ...reviewIdentity, review_hash: retentionIdentityReview.review_hash },
  );
  await ok('root', 'POST', `/api/admin/saccos/${org}/kyc-retention-policy`, {
    request_id: v7(),
    minimum_days: 0,
    policy_reference: 'SYNTHETIC POLICY ONLY; not a legal default',
    reason: 'Disposable closed-client evidence removal acceptance',
    policy_attested: true,
  });
  const retentionPath = retentionKycUrl + '/retention';
  assert.equal(
    (await ok('maker', 'GET', retentionPath)).can_propose,
    false,
    'An active client cannot lose identity payloads through retention',
  );
  const closureCode = (await native(root, 'GET', 'codes')).find(
    (c) => c.name === 'ClientClosureReason',
  );
  assert(closureCode);
  // The native result identifies the parent code as resourceId and the new
  // selectable reason as subResourceId.
  const closureReasonResult = await native(
    root,
    'POST',
    `codes/${closureCode.id}/codevalues`,
    {
      name: `${prefix}_retention`,
      position: 1,
    },
  );
  const closureReason = closureReasonResult.subResourceId;
  assert.match(closureReason, /^[1-9]\d*$/);
  const closureTemplate = await ok(
    'maker',
    'GET',
    `/api/saccos/${org}/records/members?template=true&operation=member.close`,
  );
  assert(
    closureTemplate.narrations.some((r) => r.id === closureReason),
    'Client closure reasons must be selectable',
  );
  await execute(
    'member.close',
    { closureDate: today, closureReasonId: closureReason },
    retentionClient,
  );
  const closedNative = await native(root, 'GET', `clients/${retentionClient}`);
  assert.equal(closedNative.status.id, '600');
  let retentionEvidence = await ok('maker', 'GET', retentionPath);
  assert.equal(retentionEvidence.can_propose, true);
  const disposalRequest = {
    action: 'propose',
    request_id: v7(),
    reason: 'Synthetic policy and closed-client review',
    view_hash: retentionEvidence.view_hash,
    confirmed: true,
  };
  const disposalProposal = await ok(
    'maker',
    'POST',
    retentionPath,
    disposalRequest,
  );
  const disposalReview = await ok(
    'checker',
    'GET',
    retentionPath + '/' + disposalProposal.id,
  );
  assert.equal(disposalReview.can_approve, true);
  const disposeBody = {
    action: 'decide',
    request_id: disposalProposal.id,
    reason: 'Independent synthetic policy, hold and backup handling check',
    review_hash: disposalReview.review_hash,
    approved: true,
    confirmed: true,
  };
  assert.equal(
    (await call('maker', 'POST', retentionPath, disposeBody)).statusCode,
    403,
    'A maker cannot approve disposal',
  );
  const disposed = await ok('checker', 'POST', retentionPath, disposeBody);
  assert.equal(disposed.documents_removed, 1);
  assert.equal(disposed.profiles_removed, 1);
  assert.deepEqual(
    await ok('checker', 'POST', retentionPath, disposeBody),
    disposed,
  );
  assert.equal(
    (
      await call(
        'maker',
        'GET',
        retentionKycUrl + '/documents/' + retentionDocument.id,
      )
    ).statusCode,
    410,
  );
  assert.equal(
    (
      await call(
        'maker',
        'GET',
        retentionKycUrl + '/submissions/' + retentionSubmission.id,
      )
    ).statusCode,
    410,
  );
  const removedIdentity = await ok('maker', 'GET', retentionKycUrl);
  assert.equal(removedIdentity.documents[0].removed, true);
  assert.equal(removedIdentity.submissions[0].status, 'evidence_removed');
  retentionEvidence = await ok('maker', 'GET', retentionPath);
  assert.equal(retentionEvidence.bundle.documents.length, 0);
  assert.equal(retentionEvidence.proposals[0].status, 'approved');
  assert.equal(
    (await ok('member', 'GET', kycUrl)).documents[0].removed,
    false,
    'Another client evidence must remain intact',
  );
  await ok('checker', 'POST', bindingUrl, {
    action: 'revoke',
    reason: 'Disposable member online access revocation',
  });
  assert.deepEqual(await ok('member', 'GET', '/api/member/institutions'), []);
  assert.equal((await call('member', 'GET', kycUrl)).statusCode, 403);
  assert.equal(
    (
      await call(
        'member',
        'GET',
        `/api/member/institutions/${org}/records/savings?record=${savingsId}`,
      )
    ).statusCode,
    403,
  );
  assert.equal(
    (await native(root, 'GET', 'users')).some(
      (u) => u.username === `ym_${memberProposal.id.replaceAll('-', '')}`,
    ),
    false,
  );
  stage = 'cash count and physical recount';
  const makerSession = await ok('maker', 'GET', '/api/session');
  await setup('role', {
    org,
    person: makerSession.user.person_id,
    role: 'teller',
    enabled: true,
  });
  await setup('role', {
    org,
    person: makerSession.user.person_id,
    role: 'manager',
    enabled: false,
  });
  const assigned = await ok(
    'maker',
    'GET',
    `/api/saccos/${org}/tellers/${tellerId}/cashiers`,
  );
  assert.deepEqual(
    assigned.cashiers.map((c) => c.id),
    [cashierId],
    'Teller lists must be restricted to their actual native staff assignment',
  );
  assert.equal(
    (
      await call(
        'maker',
        'GET',
        `/api/saccos/${org}/tellers/${tellerId}/cashiers?cashier=${otherCashierId}&currency=UGX`,
      )
    ).statusCode,
    403,
  );
  assert.equal(
    (
      await call('maker', 'POST', `/api/saccos/${org}/commands`, {
        request_id: v7(),
        operation: 'cashier.settle',
        record: tellerId,
        sub_record: otherCashierId,
        values: {
          currencyCode: 'UGX',
          txnDate: today,
          txnAmount: '1',
          txnNote: 'Denied other drawer fixture',
        },
      })
    ).statusCode,
    403,
  );
  const settlement = await submit(
    'cashier.settle',
    {
      currencyCode: 'UGX',
      txnDate: today,
      txnAmount: '40',
      txnNote: 'Disposable physical cashier return',
    },
    tellerId,
    cashierId,
  );
  await check(settlement);
  const returnedCash = await cashSummary();
  assert.equal(fineractMinor(returnedCash.sumCashSettlement, 0), '40');
  assert(
    returnedCash.cashierTransactions.pageItems.some(
      (row) =>
        row.txnType.value === 'Return' &&
        fineractMinor(row.txnAmount, 0) === '40',
    ),
    'The same-day return must remain visible in the transaction list',
  );
  assert.equal(
    BigInt(fineractMinor((await cashSummary()).netCash, 0)),
    beforeAllocation + 60n,
  );
  await ok('maker', 'POST', `/api/saccos/${org}/commands`, settlement.command);
  assert.equal(
    BigInt(fineractMinor((await cashSummary()).netCash, 0)),
    beforeAllocation + 60n,
    'Settlement replay must not duplicate cash returned',
  );
  stage = 'saved physical counts and independent zero-variance recount';
  const countUrl = `/api/saccos/${org}/tellers/${tellerId}/cashiers/${cashierId}/counts`;
  const expectedPhysical = fineractMinor((await cashSummary()).netCash, 0);
  const offCount = await ok('maker', 'POST', countUrl, {
    action: 'submit',
    id: v7(),
    currency: 'UGX',
    digits: 0,
    physical: (BigInt(expectedPhysical) + 1n).toString(),
    note: 'Disposable deliberate discrepancy',
  });
  assert.equal(offCount.variance_minor, '1');
  assert.equal(
    (
      await call('checker', 'POST', countUrl, {
        action: 'verify',
        id: offCount.id,
        physical: (BigInt(expectedPhysical) + 1n).toString(),
        note: 'Cannot accept this discrepancy',
        review_hash: offCount.review_hash,
      })
    ).statusCode,
    409,
  );
  await ok('checker', 'POST', countUrl, {
    action: 'reject',
    id: offCount.id,
    note: 'Record a corrected physical count; no adjustment is posted',
    review_hash: offCount.review_hash,
  });
  const countInput = {
    action: 'submit',
    id: v7(),
    currency: 'UGX',
    digits: 0,
    physical: expectedPhysical,
    note: 'Disposable zero-variance count',
  };
  const actualCount = await ok('maker', 'POST', countUrl, countInput);
  assert.deepEqual(
    await ok('maker', 'POST', countUrl, countInput),
    actualCount,
  );
  assert.equal(
    (
      await call('maker', 'POST', countUrl, {
        action: 'verify',
        id: actualCount.id,
        physical: expectedPhysical,
        note: 'Self verification denied',
        review_hash: actualCount.review_hash,
      })
    ).statusCode,
    403,
  );
  const verifiedCount = await ok('checker', 'POST', countUrl, {
    action: 'verify',
    id: actualCount.id,
    physical: expectedPhysical,
    note: 'Independent physical recount matched',
    review_hash: actualCount.review_hash,
  });
  assert.equal(verifiedCount.status, 'verified');
  assert.equal(verifiedCount.closed, false);
  const afterCash = await ok(
    'checker',
    'POST',
    `/api/saccos/${org}/reports/${pdfReport.id}/json`,
    {
      parameters: { officeId: office, currencyCode: 'UGX', asOfDate: today },
    },
  );
  const glBalance = (result, name) => {
    const code = result.columns.indexOf('account_code'),
      debit = result.columns.indexOf('debit_balance'),
      credit = result.columns.indexOf('credit_balance');
    assert(code >= 0 && debit >= 0 && credit >= 0);
    const row = result.rows.find((r) => r[code] === `${prefix}_${name}`);
    return row
      ? BigInt(fineractMinor(row[debit], 0)) -
          BigInt(fineractMinor(row[credit], 0))
      : 0n;
  };
  assert.equal(
    glBalance(afterCash, 'tellerCash') - glBalance(trial, 'tellerCash'),
    60n,
    'Native drawer asset must match allocated cash less returned cash',
  );
  assert.equal(
    glBalance(afterCash, 'cash') - glBalance(trial, 'cash'),
    -60n,
    'Vault and drawer postings must conserve cash',
  );
  stage = 'customer cash after current teller and checker drawer assignments';
  const assignedBefore = BigInt(await balance());
  const makerBookBefore = BigInt(
    fineractMinor((await cashSummary()).netCash, 0),
  );
  const checkerSummary = () =>
    ok(
      'checker',
      'GET',
      `/api/saccos/${org}/tellers/${tellerId}/cashiers?cashier=${otherCashierId}&currency=UGX`,
    );
  const checkerBookBefore = BigInt(
    fineractMinor((await checkerSummary()).netCash, 0),
  );
  const assignedDeposit = await submit(
    'savings.deposit',
    { transactionDate: today, transactionAmount: '7', paymentTypeId },
    savingsId,
  );
  const holdPath = `/api/saccos/${org}/tellers/${tellerId}/cashiers/${cashierId}/day-review`;
  const holdRequest = { action: 'start', id: v7() };
  assert.deepEqual(
    await ok('checker', 'POST', holdPath, holdRequest),
    { status: 'unsettled' },
    'A pending native approval must block the posting hold',
  );
  assert.equal(
    BigInt(await balance()),
    assignedBefore,
    'A fully assigned teller still requires independent approval',
  );
  const assignedDepositId = await check(assignedDeposit);
  assert.equal(BigInt(await balance()), assignedBefore + 7n);
  const assignedDepositCustody = await ok(
    'maker',
    'GET',
    `/api/saccos/${org}/tellers/${tellerId}/cashiers/${cashierId}/custody/savings/${assignedDepositId}`,
  );
  assert.equal(assignedDepositCustody.maker, maker.userId);
  assert.equal(assignedDepositCustody.maker_staff, maker.staffId);
  assert.equal(assignedDepositCustody.checker, checker.userId);
  assert.equal(assignedDepositCustody.belongs_to_drawer, true);
  assert.equal(assignedDepositCustody.admission_status, 'matched');
  assert.equal(
    (await custody('savings', assignedDepositId, otherCashierId))
      .admission_status,
    'other_drawer',
  );
  const assignedWithdrawal = await submit(
    'savings.withdraw',
    { transactionDate: today, transactionAmount: '3', paymentTypeId },
    savingsId,
  );
  assert.equal(BigInt(await balance()), assignedBefore + 7n);
  const assignedWithdrawalId = await check(assignedWithdrawal);
  assert.equal(BigInt(await balance()), assignedBefore + 4n);
  // Persist the actual admission-time verified native identities separately from
  // the eventual command result and current employee links.
  const admissionDb = new pg.Client({
    connectionString: process.env.TEST_DB_URL,
  });
  await admissionDb.connect();
  try {
    for (const receipt of [assignedDeposit, assignedWithdrawal]) {
      const rows = (
        await admissionDb.query(
          "select a.actor_id,a.engine_user,a.operation,s.evidence from private.sacco_admission a join private.sacco_admission_scope s using(kind,request_id) where a.organisation_id=$1 and a.kind='command' and a.request_id=$2",
          [org, receipt.command.request_id],
        )
      ).rows;
      assert.equal(rows.length, 1);
      assert.equal(rows[0].actor_id, makerSession.user.person_id);
      assert.equal(rows[0].engine_user, maker.userId);
      assert.equal(rows[0].operation, receipt.command.operation);
      assert.deepEqual(rows[0].evidence, {
        office,
        staff: maker.staffId,
        record: savingsId,
        dates: { transactionDate: today },
        drawer: {
          status: 'observed',
          teller: tellerId,
          cashier: cashierId,
          staff: maker.staffId,
          office,
          day: today,
          start: today,
          end: today,
        },
      });
      const approvals = (
        await admissionDb.query(
          "select a.engine_user,s.evidence from private.sacco_admission a join private.sacco_admission_scope s using(kind,request_id) where a.organisation_id=$1 and a.operation='checker.approve' and s.evidence->>'record'=$2",
          [org, receipt.result.result.command_id],
        )
      ).rows;
      assert.equal(approvals.length, 1);
      assert.equal(approvals[0].engine_user, checker.userId);
      assert.equal(approvals[0].evidence.staff, checker.staffId);
    }
  } finally {
    await admissionDb.end();
  }
  const assignedWithdrawalCustody = await custody(
    'savings',
    assignedWithdrawalId,
  );
  assert.equal(assignedWithdrawalCustody.action, 'WITHDRAWAL');
  assert.equal(assignedWithdrawalCustody.maker, maker.userId);
  assert.equal(assignedWithdrawalCustody.maker_staff, maker.staffId);
  assert.equal(assignedWithdrawalCustody.checker, checker.userId);
  assert.equal(assignedWithdrawalCustody.belongs_to_drawer, true);
  assert.equal(assignedWithdrawalCustody.admission_status, 'matched');
  stage = 'cashier day original-maker subtotal and incomplete coverage';
  const dayReview = (drawer, session = 'checker') =>
    call(
      session,
      'GET',
      `/api/saccos/${org}/tellers/${tellerId}/cashiers/${drawer}/day-review?currency=UGX`,
    );
  const review = await dayReview(cashierId);
  assert.equal(review.statusCode, 200, review.body);
  const day = review.json();
  assert.equal(day.day, today);
  assert.equal(day.received, '7');
  assert.equal(day.paid, '3');
  assert.equal(day.confirmed_subtotal, '64');
  assert.equal(day.cash_journal.mapping_ready, true);
  assert(day.cash_journal.journal_count > 0);
  for (const transaction of [assignedDepositId, assignedWithdrawalId])
    assert(
      !day.cash_journal.exceptions.some(
        (row) =>
          row.reference === `savings:${transaction}` &&
          row.reason === 'amount_mismatch',
      ),
      'Assigned savings cash must agree with the mapped native cash journal',
    );
  assert.equal(
    (
      await call(
        'checker',
        'GET',
        `/api/saccos/${org}/reports/${journalReport.id}`,
      )
    ).statusCode,
    403,
  );

  assert(
    day.unresolved.length > 0,
    'Cash with missing original drawer evidence must be listed',
  );
  assert.equal(day.coverage_complete, false);
  assert.equal(day.closed, false);
  const checkerDay = await dayReview(otherCashierId);
  assert.equal(checkerDay.statusCode, 200, checkerDay.body);
  assert.equal(checkerDay.json().received, '0');
  assert.equal(checkerDay.json().paid, '0');
  assert.equal((await dayReview(cashierId, 'maker')).statusCode, 403);
  assert.equal(
    (
      await call(
        'checker',
        'GET',
        `/api/saccos/${org}/reports/${postingQueueReport.id}`,
      )
    ).statusCode,
    403,
  );
  assert.equal(
    (await call('checker', 'GET', `/api/saccos/${org}/reports/${dayReport.id}`))
      .statusCode,
    403,
  );
  stage = 'cashier day posting hold and repeatable evidence';
  const held = await ok('checker', 'POST', holdPath, holdRequest);
  assert.equal(held.status, 'held');
  assert.equal(held.id, holdRequest.id);
  try {
    const first = await ok('checker', 'GET', `${holdPath}?currency=UGX`);
    assert.match(first.held_evidence_hash, /^[a-f0-9]{64}$/);
    assert.equal(first.closed, false);
    assert.equal(first.confirmed_subtotal, '64');
    const blocked = await call('maker', 'POST', `/api/saccos/${org}/commands`, {
      request_id: v7(),
      operation: 'savings.deposit',
      record: savingsId,
      values: { transactionDate: today, transactionAmount: '1', paymentTypeId },
    });
    assert.equal(blocked.statusCode, 409);
    assert.equal(blocked.json().error, 'SACCO_CASH_REVIEW_HELD');
    assert.equal(BigInt(await balance()), assignedBefore + 4n);
    const second = await ok('checker', 'GET', `${holdPath}?currency=UGX`);
    assert.equal(second.held_evidence_hash, first.held_evidence_hash);
    const dayCountPath = holdPath.replace(/day-review$/, 'day-count');
    const savedBook = await ok('checker', 'POST', dayCountPath, {
      id: held.id,
      action: 'save',
      currency: 'UGX',
      evidence_hash: first.held_evidence_hash,
    });
    assert.equal(savedBook.status, 'awaiting_count');
    const counting = await ok('maker', 'GET', dayCountPath);
    assert.equal(counting.can_count, true);
    assert.equal(counting.subtotal, null);
    const tellerCount = { id: held.id, action: 'count', amount: '64' };
    assert.equal(
      (await ok('maker', 'POST', dayCountPath, tellerCount)).status,
      'awaiting_recount',
    );
    const blind = await ok('checker', 'GET', dayCountPath);
    assert.equal(blind.can_recount, true);
    assert.equal(blind.count_minor, null);
    assert.equal(blind.subtotal, null);
    const recount = { id: held.id, action: 'recount', amount: '64' };
    assert.equal(
      (await call('maker', 'POST', dayCountPath, recount)).statusCode,
      403,
    );
    const verified = await ok('checker', 'POST', dayCountPath, recount);
    assert.equal(verified.status, 'counts_agree');
    assert.equal(verified.count_minor, '64');
    assert.equal(verified.recount_minor, '64');
    assert.equal(verified.coverage_complete, false);
    assert.equal(verified.closed, false);
    assert.deepEqual(
      await ok('checker', 'POST', dayCountPath, recount),
      verified,
    );
    const underlying = Fineract.prototype.request;
    Fineract.prototype.request = function (method, path, body, key) {
      if (
        method === 'GET' &&
        path.startsWith(
          `runreports/${encodeURIComponent(cashierDayReport.name)}?`,
        )
      )
        throw new ApiError(503, 'FINERACT_UNAVAILABLE');
      return underlying.call(this, method, path, body, key);
    };
    try {
      const unavailable = await ok(
        'checker',
        'GET',
        `${holdPath}?currency=UGX`,
      );
      assert.equal(unavailable.evidence_available, false);
      assert.equal(unavailable.hold.id, held.id);
      assert.equal(unavailable.confirmed_subtotal, undefined);
    } finally {
      Fineract.prototype.request = underlying;
    }
  } finally {
    assert.deepEqual(
      await ok('checker', 'POST', holdPath, { action: 'release', id: held.id }),
      { status: 'open' },
    );
  }
  assert.equal(
    (await ok('checker', 'GET', `${holdPath}?currency=UGX`)).held_evidence_hash,
    null,
  );
  const retained = await ok(
    'maker',
    'GET',
    holdPath.replace(/day-review$/, 'day-count'),
  );
  assert.equal(retained.status, 'counts_agree');
  assert.equal(retained.closed, false);
  assert.equal(
    (
      await call(
        'maker',
        'GET',
        `/api/saccos/${org}/tellers/${tellerId}/cashiers/${otherCashierId}/custody/savings/${assignedDepositId}`,
      )
    ).statusCode,
    403,
    'A teller cannot use custody review to inspect another employee drawer',
  );
  const makerBookAfter = BigInt(
    fineractMinor((await cashSummary()).netCash, 0),
  );
  const checkerBookAfter = BigInt(
    fineractMinor((await checkerSummary()).netCash, 0),
  );
  assert.equal(
    makerBookAfter - makerBookBefore + checkerBookAfter - checkerBookBefore,
    4n,
    'The creator-based read adapter must count each posted cash movement once across both drawers',
  );
  await ok(
    'maker',
    'POST',
    `/api/saccos/${org}/commands`,
    assignedDeposit.command,
  );
  await ok(
    'maker',
    'POST',
    `/api/saccos/${org}/commands`,
    assignedWithdrawal.command,
  );
  assert.equal(
    BigInt(await balance()),
    assignedBefore + 4n,
    'Assigned-staff replay cannot move customer money twice',
  );
  const assignedCash = await ok(
    'checker',
    'POST',
    `/api/saccos/${org}/reports/${pdfReport.id}/json`,
    { parameters: { officeId: office, currencyCode: 'UGX', asOfDate: today } },
  );
  assert.equal(
    glBalance(assignedCash, 'cash') +
      glBalance(assignedCash, 'tellerCash') -
      glBalance(afterCash, 'cash') -
      glBalance(afterCash, 'tellerCash'),
    4n,
    'Posted receipts and payments must conserve combined native vault/drawer cash assets',
  );
  assert.equal(
    glBalance(assignedCash, 'savings') - glBalance(afterCash, 'savings'),
    -4n,
    'The assigned-staff cash asset increase must match the customer savings liability increase',
  );
  console.log(
    JSON.stringify({
      proof: 'local-assigned-teller-customer-cash',
      originalMakerStaffVerified: true,
      independentApproval: true,
      savingsDelta: '4',
      makerBookDelta: (makerBookAfter - makerBookBefore).toString(),
      checkerBookDelta: (checkerBookAfter - checkerBookBefore).toString(),
      nativeCashAssetsMatched: true,
      closed: false,
    }),
  );
  stage = 'cross-branch native cash is visible to head-office review';
  const apiDate = { dateFormat: 'yyyy-MM-dd', locale: 'en' };
  let branchTxn;
  let branchOffice;
  // Deliberately post a cash movement without a Yapesa admission in this
  // disposable engine. Head office must see the movement as unresolved.
  await native(root, 'PUT', `configurations/${oldConfiguration.id}`, {
    enabled: false,
  });
  try {
    branchOffice = scalarId(
      await native(root, 'POST', 'offices', {
        name: `${prefix} separate branch`,
        parentId: office,
        openingDate: start,
        ...apiDate,
      }),
    );
    const branchClient = scalarId(
      await native(root, 'POST', 'clients', {
        officeId: branchOffice,
        legalFormId: '1',
        firstname: 'CrossBranch',
        lastname: 'SyntheticMember',
        active: true,
        activationDate: today,
        submittedOnDate: today,
        ...apiDate,
      }),
    );
    const branchSavings = scalarId(
      await native(root, 'POST', 'savingsaccounts', {
        clientId: branchClient,
        productId: product,
        submittedOnDate: today,
        ...apiDate,
      }),
    );
    await native(
      root,
      'POST',
      `savingsaccounts/${branchSavings}?command=approve`,
      {
        approvedOnDate: today,
        ...apiDate,
      },
    );
    await native(
      root,
      'POST',
      `savingsaccounts/${branchSavings}?command=activate`,
      {
        activatedOnDate: today,
        ...apiDate,
      },
    );
    branchTxn = scalarId(
      await native(
        root,
        'POST',
        `savingsaccounts/${branchSavings}/transactions?command=deposit`,
        {
          transactionDate: today,
          transactionAmount: '17',
          paymentTypeId,
          ...apiDate,
        },
      ),
    );
  } finally {
    await native(root, 'PUT', `configurations/${oldConfiguration.id}`, {
      enabled: true,
    });
  }
  const crossBranch = await ok('checker', 'GET', `${holdPath}?currency=UGX`);
  assert.equal(crossBranch.confirmed_subtotal, '64');
  assert.equal(crossBranch.closed, false);
  assert(
    crossBranch.unresolved.some(
      (row) =>
        row.reference === `savings:${branchTxn}` &&
        row.posting_office === branchOffice,
    ),
    'Cash at another native office must appear even without a Yapesa admission',
  );
  stage = 'manual cash journal changes the held evidence and blocks a recount';
  const journalHold = await ok('checker', 'POST', holdPath, {
    ...holdRequest,
    id: v7(),
  });
  assert.equal(journalHold.status, 'held');
  try {
    const before = await ok('checker', 'GET', `${holdPath}?currency=UGX`);
    const dayCountPath = holdPath.replace(/day-review$/, 'day-count');
    await ok('checker', 'POST', dayCountPath, {
      id: journalHold.id,
      action: 'save',
      currency: 'UGX',
      evidence_hash: before.held_evidence_hash,
    });
    await ok('maker', 'POST', dayCountPath, {
      id: journalHold.id,
      action: 'count',
      amount: '64',
    });
    // This isolated fixture deliberately exercises a native-only manual posting.
    // The Yapesa hold still blocks gateway admissions.
    await native(root, 'PUT', `configurations/${oldConfiguration.id}`, {
      enabled: false,
    });
    try {
      await native(root, 'POST', 'journalentries', {
        officeId: office,
        currencyCode: 'UGX',
        transactionDate: today,
        ...apiDate,
        debits: [{ glAccountId: gl.cash, amount: '1' }],
        credits: [{ glAccountId: gl.equity, amount: '1' }],
      });
    } finally {
      await native(root, 'PUT', `configurations/${oldConfiguration.id}`, {
        enabled: true,
      });
    }
    const after = await ok('checker', 'GET', `${holdPath}?currency=UGX`);
    assert.equal(after.confirmed_subtotal, before.confirmed_subtotal);
    assert(
      after.cash_journal.exceptions.some((row) => row.reason === 'manual'),
    );
    assert.notEqual(after.held_evidence_hash, before.held_evidence_hash);
    const refused = await call('checker', 'POST', dayCountPath, {
      id: journalHold.id,
      action: 'recount',
      amount: '64',
    });
    assert.equal(refused.statusCode, 409, refused.body);
    assert.equal(refused.json().error, 'SACCO_CASH_COUNT_CHANGED');
  } finally {
    await ok('checker', 'POST', holdPath, {
      action: 'release',
      id: journalHold.id,
    });
  }
  stage = 'multi-drawer closing receipt, mismatch rejection and posting cutoff';
  const closingDay = iso(-1);
  // The maker has already returned to the teller-only role. Provision the
  // isolated historical assignment through the fixture's native administrator.
  const nativeAssignment = await native(
    root,
    'POST',
    `tellers/${tellerId}/cashiers`,
    {
      staffId: maker.staffId,
      startDate: closingDay,
      endDate: closingDay,
      isFullDay: true,
      ...apiDate,
    },
  );
  const secondNativeAssignment = await native(
    root,
    'POST',
    `tellers/${tellerId}/cashiers`,
    {
      staffId: checker.staffId,
      startDate: closingDay,
      endDate: closingDay,
      isFullDay: true,
      ...apiDate,
    },
  );
  await setup('role', {
    org,
    person: makerSession.user.person_id,
    role: 'manager',
    enabled: true,
  });
  const dateKey = closingDay.replaceAll('-', '');
  const closingAssignments = await native(
    maker.client,
    'GET',
    `tellers/${tellerId}/cashiers?fromdate=${dateKey}&todate=${dateKey}`,
  );
  const closingCashier = cashierFor(
    maker.staffId,
    nativeAssignment.subResourceId,
    closingAssignments.cashiers.filter(
      (assignment) =>
        cashAssignmentDate(assignment.startDate) === closingDay &&
        cashAssignmentDate(assignment.endDate) === closingDay,
    ),
  );
  const secondCashier = cashierFor(
    checker.staffId,
    secondNativeAssignment.subResourceId,
    closingAssignments.cashiers.filter(
      (assignment) =>
        cashAssignmentDate(assignment.startDate) === closingDay &&
        cashAssignmentDate(assignment.endDate) === closingDay,
    ),
  );
  const secondPath = `/api/saccos/${org}/tellers/${tellerId}/cashiers/${secondCashier}/day-review`;
  const secondCountPath = secondPath.replace(/day-review$/, 'day-count');
  async function countSecondDrawer(recount) {
    const hold = await ok('maker', 'POST', secondPath, {
      action: 'start',
      id: v7(),
    });
    assert.equal(hold.status, 'held');
    const evidence = await ok('maker', 'GET', `${secondPath}?currency=UGX`);
    const close = {
      action: 'close',
      id: hold.id,
      currency: 'UGX',
      evidence_hash: evidence.held_evidence_hash,
    };
    await ok('maker', 'POST', secondCountPath, { ...close, action: 'save' });
    await ok('checker', 'POST', secondCountPath, {
      action: 'count',
      id: hold.id,
      amount: '0',
    });
    const result = await ok('maker', 'POST', secondCountPath, {
      action: 'recount',
      id: hold.id,
      amount: recount,
    });
    assert.equal(
      result.status,
      recount === '0' ? 'counts_agree' : 'counts_differ',
    );
    return close;
  }
  const mismatch = await countSecondDrawer('1');
  await ok('maker', 'POST', secondPath, { action: 'release', id: mismatch.id });
  const closingPath = `/api/saccos/${org}/tellers/${tellerId}/cashiers/${closingCashier}/day-review`;
  const countPath = closingPath.replace(/day-review$/, 'day-count');
  const closeHold = await ok('checker', 'POST', closingPath, {
    action: 'start',
    id: v7(),
  });
  assert.equal(closeHold.status, 'held');
  const closeEvidence = await ok(
    'checker',
    'GET',
    `${closingPath}?currency=UGX`,
  );
  assert.equal(closeEvidence.confirmed_subtotal, '0');
  assert.deepEqual(closeEvidence.unresolved, []);
  const close = {
    action: 'close',
    id: closeHold.id,
    currency: 'UGX',
    evidence_hash: closeEvidence.held_evidence_hash,
  };
  assert.equal(
    (await call('checker', 'POST', closingPath, close)).statusCode,
    409,
  );
  await ok('checker', 'POST', countPath, { ...close, action: 'save' });
  await ok('maker', 'POST', countPath, {
    action: 'count',
    id: closeHold.id,
    amount: '0',
  });
  await ok('checker', 'POST', countPath, {
    action: 'recount',
    id: closeHold.id,
    amount: '0',
  });
  assert.equal(
    (await ok('checker', 'GET', `${closingPath}?currency=UGX`)).close_status,
    'native_period',
  );
  await native(root, 'PUT', `configurations/${oldConfiguration.id}`, {
    enabled: false,
  });
  try {
    for (const officeId of [office, branchOffice])
      await native(root, 'POST', 'glclosures', {
        officeId,
        closingDate: closingDay,
        comments: 'Disposable verified cashier day',
        ...apiDate,
      });
  } finally {
    await native(root, 'PUT', `configurations/${oldConfiguration.id}`, {
      enabled: true,
    });
  }
  const blockedBySecondDrawer = await ok(
    'checker',
    'GET',
    `${closingPath}?currency=UGX`,
  );
  assert.equal(blockedBySecondDrawer.close_status, 'counts');
  assert.equal(blockedBySecondDrawer.close_cashier, secondCashier);
  assert.equal(
    (await call('checker', 'POST', closingPath, close)).statusCode,
    409,
  );
  await ok('checker', 'POST', closingPath, { action: 'release', id: close.id });
  const finalClose = await countSecondDrawer('0');
  assert.equal(
    (await ok('maker', 'GET', `${secondPath}?currency=UGX`)).close_status,
    'complete',
  );
  const closeReceipt = await ok('maker', 'POST', secondPath, finalClose);
  assert.equal(closeReceipt.closed, true);
  assert.equal(closeReceipt.day, closingDay);
  assert.equal(closeReceipt.amount_minor, '0');
  assert.equal(closeReceipt.drawer_count, 2);
  assert.deepEqual(
    await ok('maker', 'POST', secondPath, finalClose),
    closeReceipt,
  );
  assert.deepEqual(
    (await ok('checker', 'GET', `${closingPath}?currency=UGX`)).receipt,
    closeReceipt,
  );
  await setup('role', {
    org,
    person: makerSession.user.person_id,
    role: 'manager',
    enabled: false,
  });
  const cutoffBlocked = await call(
    'maker',
    'POST',
    `/api/saccos/${org}/commands`,
    {
      request_id: v7(),
      operation: 'savings.deposit',
      record: savingsId,
      values: {
        transactionDate: closingDay,
        transactionAmount: '1',
        paymentTypeId,
      },
    },
  );
  assert.equal(cutoffBlocked.statusCode, 409, cutoffBlocked.body);
  assert.equal(cutoffBlocked.json().error, 'SACCO_POSTING_CUTOFF');
  stage = 'durable native staff creation and revocation';
  const staffJob = {
    request_id: v7(),
    person: makerSession.user.person_id,
    office,
    staff: maker.staffId,
    roles: ['teller'],
    reason: 'Disposable automatic individual staff provisioning',
  };
  await ok('root', 'POST', `/api/admin/saccos/${org}/staff-sync`, staffJob);
  assert.equal(
    (await call('maker', 'GET', `/api/saccos/${org}`)).statusCode,
    403,
  );
  await ok(
    'root',
    'POST',
    `/api/admin/sacco-staff-sync/${staffJob.request_id}/run`,
    {},
  );
  const autoLinked = await ok('maker', 'GET', `/api/saccos/${org}`);
  assert.equal(
    autoLinked.linked,
    true,
    'Generated native credentials remain server-only and link automatically',
  );
  const generatedName = `yp_${staffJob.request_id.replaceAll('-', '')}`;
  assert.equal(
    (await native(root, 'GET', 'users')).filter(
      (u) => u.username === generatedName,
    ).length,
    1,
  );
  await ok(
    'root',
    'POST',
    `/api/admin/sacco-staff-sync/${staffJob.request_id}/run`,
    {},
  );
  assert.equal(
    (await native(root, 'GET', 'users')).filter(
      (u) => u.username === generatedName,
    ).length,
    1,
    'Completed job replay cannot create another identity',
  );
  await assert.rejects(() =>
    maker.client.request('POST', 'authentication', maker.credentials),
  );
  stage = 'managed staff disconnect and password-free verified reconnect';
  await ok('maker', 'POST', `/api/saccos/${org}/disconnect`, {
    device_id: v7(),
  });
  const disconnectedManaged = await ok('maker', 'GET', `/api/saccos/${org}`);
  assert.equal(disconnectedManaged.linked, false);
  assert.equal(disconnectedManaged.can_reconnect, true);
  assert(!JSON.stringify(disconnectedManaged).includes('credential'));
  assert.equal(
    (await call('maker', 'GET', `/api/saccos/${org}/catalog`)).statusCode,
    403,
  );
  await ok('maker', 'POST', `/api/saccos/${org}/reconnect`, {
    device_id: v7(),
  });
  await ok('maker', 'POST', `/api/saccos/${org}/reconnect`, {
    device_id: v7(),
  });
  assert.equal((await ok('maker', 'GET', `/api/saccos/${org}`)).linked, true);
  await ok('maker', 'GET', `/api/saccos/${org}/catalog`);
  stage = 'live managed native permission drift denial';
  const managedNativeUser = (await native(root, 'GET', 'users')).find(
    (u) => u.username === generatedName,
  );
  const managedDetails = await native(
    root,
    'GET',
    `users/${managedNativeUser.id}`,
  );
  assert.equal(managedDetails.selectedRoles.length, 1);
  const managedRoleId = managedDetails.selectedRoles[0].id;
  const managedRolePermissions = await native(
    root,
    'GET',
    `roles/${managedRoleId}/permissions`,
  );
  const managedPermissionFlags = Object.fromEntries(
    managedRolePermissions.permissionUsageData.map((p) => [p.code, p.selected]),
  );
  try {
    await native(root, 'PUT', `roles/${managedRoleId}/permissions`, {
      permissions: { ...managedPermissionFlags, CREATE_USER: true },
    });
    assert.equal(
      (await call('maker', 'GET', `/api/saccos/${org}/catalog`)).statusCode,
      403,
      'Managed staff cannot retain undeclared native powers',
    );
  } finally {
    await native(root, 'PUT', `roles/${managedRoleId}/permissions`, {
      permissions: managedPermissionFlags,
    });
  }
  await ok('maker', 'GET', `/api/saccos/${org}/catalog`);
  // Queueing a role revocation must erase the disconnected recovery material.
  await ok('maker', 'POST', `/api/saccos/${org}/disconnect`, {
    device_id: v7(),
  });
  const revokeJob = {
    ...staffJob,
    request_id: v7(),
    roles: [],
    reason: 'Disposable full staff revocation',
  };
  await ok('root', 'POST', `/api/admin/saccos/${org}/staff-sync`, revokeJob);
  assert.equal(
    (await call('maker', 'GET', `/api/saccos/${org}`)).statusCode,
    403,
  );
  await ok(
    'root',
    'POST',
    `/api/admin/sacco-staff-sync/${revokeJob.request_id}/run`,
    {},
  );
  assert.equal(
    (await native(root, 'GET', 'users')).some(
      (u) => u.username === generatedName,
    ),
    false,
    'The native staff identity must also be revoked',
  );
  assert.equal(
    (
      await call('maker', 'POST', `/api/saccos/${org}/reconnect`, {
        device_id: v7(),
      })
    ).statusCode,
    403,
  );
  stage = 'Yapesa borrower loan application through first repayment';
  assert(activeLenderBorrower);
  const lenderDb = new pg.Client({ connectionString: process.env.TEST_DB_URL });
  await lenderDb.connect();
  const lender = v7();
  const activation = v7();
  try {
    // Seed only the verified, disposable native borrower from the earlier test.
    // A fixture alias lets the test run against the same disposable engine.
    const administrator = (await ok('root', 'GET', '/api/session')).user
      .person_id;
    await lenderDb.query(
      "insert into public.organisation(id,name,type,country_code,currency,time_zone) values($1,'Disposable lender lending workflow','lender','UG','UGX','UTC')",
      [lender],
    );
    const {
      rows: [connection],
    } = await lenderDb.query(
      "insert into private.sacco_connection(organisation_id,instance_key,tenant_id,created_by,endpoint_hash) values($1,'local_lender','default',$2,$3) returning version",
      [
        lender,
        administrator,
        createHash('sha256').update(endpoint.url).digest('hex'),
      ],
    );
    for (const [id, parent] of [
      [activeLenderBorrower.enrollment, null],
      [activation, activeLenderBorrower.enrollment],
    ]) {
      await lenderDb.query(
        "insert into private.lender_borrower_enrollment(request_id,organisation_id,connection_version,office,maker,native_maker,body_hash,status,borrower_id,activation_of) values($1,$2,$3,$4,$5,$6,$7,'approved',$8,$9)",
        [
          id,
          lender,
          connection.version,
          office,
          administrator,
          maker.userId,
          'a'.repeat(64),
          activeLenderBorrower.id,
          parent,
        ],
      );
    }
  } finally {
    await lenderDb.end();
  }
  for (const [label, actor] of [
    ['maker', maker],
    ['checker', checker],
  ]) {
    const role = {
      request_id: v7(),
      person: (await ok(label, 'GET', '/api/session')).user.person_id,
      office,
      staff: actor.staffId,
      roles: ['manager'],
      reason: 'Disposable lender loan fixture',
    };
    await ok('root', 'POST', `/api/admin/saccos/${lender}/staff-sync`, role);
    await ok(
      'root',
      'POST',
      `/api/admin/sacco-staff-sync/${role.request_id}/run`,
      {},
    );
  }
  const profilePath = `/api/lenders/${lender}/borrowers/${activeLenderBorrower.enrollment}`;
  assert.deepEqual(await ok('maker', 'GET', profilePath), {
    borrower_id: activeLenderBorrower.id,
    first_name: 'Disposable',
    last_name: 'LenderBorrower',
    mobile_number: '+256700000001',
  });
  const bankPayment = scalarId(
    await native(root, 'POST', 'paymenttypes', {
      name: `${prefix}_bank`,
      description: 'Disposable confirmed bank payment',
      isCashPayment: false,
      position: '2',
    }),
  );
  const path = `/api/lenders/${lender}/loans`;
  const initial = await ok('maker', 'GET', path);
  assert(initial.borrowers.some((value) => value.id === activation));
  assert(initial.products.some((value) => value.id === loanProduct));
  assert(initial.payments.some((value) => value.id === bankPayment));
  assert(
    initial.payments.some(
      (value) => value.id === paymentTypeId && value.cash === true,
    ),
    'Managed lender managers must see the cash option after the custody and drawer reports are installed',
  );
  assert.equal(initial.can_writeoff, true);
  async function exerciseLenderLoan(paymentMethod, cash, writeoff = false) {
    const application = v7();
    for (const [operation, values] of [
      [
        'apply',
        {
          request_id: application,
          link: activation,
          date: today,
          product: loanProduct,
          amount: '100000',
          disbursement_date: today,
        },
      ],
      ['approve', { date: today }],
      ['disburse', { date: today, payment: paymentMethod }],
      [
        'repay',
        {
          date: today,
          amount: writeoff ? '20000' : '101000',
          payment: paymentMethod,
        },
      ],
      ...(writeoff
        ? [
            [
              'writeoff',
              {
                date: today,
                amount: '81000',
                reason: 'Disposable outstanding balance write-off',
              },
            ],
          ]
        : []),
    ]) {
      stage = `Yapesa lender ${cash ? 'cash' : 'bank'} loan ${operation}`;
      const body = {
        operation,
        request_id: v7(),
        link: application,
        ...values,
      };
      if (cash && operation === 'disburse') {
        const denied = await call('maker', 'POST', path, body);
        assert.equal(denied.statusCode, 409, denied.body);
        assert.equal(denied.json().error, 'LENDER_CASH_INSUFFICIENT');
        for (const drawer of [cashierId, otherCashierId]) {
          await native(
            root,
            'POST',
            `tellers/${tellerId}/cashiers/${drawer}/allocate`,
            {
              currencyCode: 'UGX',
              txnDate: today,
              txnAmount: '200000',
              txnNote: 'Disposable lender payout proof',
              ...apiDate,
            },
            v7(),
          );
        }
      }
      if (cash && operation === 'repay') {
        const backdated = await call('maker', 'POST', path, {
          ...body,
          date: closingDay,
        });
        assert.equal(backdated.statusCode, 409);
        assert.equal(
          backdated.json().error,
          'LENDER_CASH_CURRENT_DAY_REQUIRED',
        );
      }
      if (operation === 'writeoff') {
        const stale = await call('maker', 'POST', path, {
          ...body,
          amount: '1',
        });
        assert.equal(stale.statusCode, 409);
        assert.equal(stale.json().error, 'LENDER_LOAN_REVIEW_CHANGED');
      }
      const submitted = await ok('maker', 'POST', path, body);
      assert.equal(submitted.status, 'pending', stage);
      assert.deepEqual(await ok('maker', 'POST', path, body), submitted);
      const view = await ok('checker', 'GET', path);
      const item = view.commands.find(
        (record) => record.id === body.request_id,
      );
      assert(
        item?.review,
        'Independent manager can review the exact native request',
      );
      if (operation === 'writeoff') {
        const before = await ok('maker', 'GET', `${path}/${application}`);
        assert.equal(fineractMinor(before.outstanding, 0), '81000');
        assert.equal(before.active, true);
        assert.equal(item.review.reason, values.reason);
        assert.equal(item.review.amount, values.amount);
      }
      const reviewPath = `${path}/${body.request_id}/review`;
      const decision = { decision: 'approve', hash: item.review.hash };
      assert.equal(
        (await call('maker', 'POST', reviewPath, decision)).statusCode,
        403,
      );
      const result = await ok('checker', 'POST', reviewPath, decision);
      assert.equal(result.status, 'posted', stage);
      assert(result.resource_id);
      if (cash && (operation === 'disburse' || operation === 'repay')) {
        assert.equal(
          result.cashier,
          cashierId,
          'Cash custody retains the original maker drawer',
        );
        assert(result.cash_transaction);
      }

      assert.deepEqual(await ok('maker', 'POST', path, body), result);
    }
    const lenderLoan = await ok('maker', 'GET', `${path}/${application}`);
    assert.equal(fineractMinor(lenderLoan.outstanding, 0), '0');
    assert.equal(
      fineractMinor(lenderLoan.repaid, 0),
      writeoff ? '20000' : '101000',
    );
    assert.equal(lenderLoan.active, false);
  }
  await exerciseLenderLoan(bankPayment, false, true);
  await exerciseLenderLoan(paymentTypeId, true);
  console.log(
    JSON.stringify({
      proof: 'local-sacco-savings-through-yapesa',
      fineractVersion: '1.12.0',
      actualVerifiedYapesaStaff: true,
      assignedIndividualEngineIdentities: true,
      memberPhonePinClientBoundReadOnlyAccessAndRevocation: true,
      automaticStaffCreationQuarantineReplayAndNativeRevocation: true,
      requesterSelfCheckRejected: true,
      pendingCashNotPosted: true,
      duplicateCashPrevented: true,
      actualResponseLossReconciledIndependently: true,
      uncertainDispatchNeverRetried: true,
      actualNativeTrialBalanceIncomeAndBalanceSheetVerified: true,
      individuallyAuthorisedReportPdfVerified: true,
      nativeCurrentPortfolioRiskAndCollectionsVerified: true,
      staffRescheduleWithIndependentApprovalVerified: true,
      loanOfficerAccountingReportsDenied: true,
      nativeCashAllocationAndSettlementWithIndependentApproval: true,
      cashierParentAndOwnStaffScopeEnforced: true,
      immutableCountAndIndependentZeroVarianceVerification: true,
      withdrawalBalanceMatched: true,
      nativeSharesAndDividendApprovalVerified: true,
      nativeDividendSavingsCreditVerified: true,
      repeatedDividendJobDidNotDuplicateCredit: true,
      nativeLoanLifecycleVerified: true,
      lenderLoanApplicationThroughFirstRepaymentVerified: true,
      lenderWriteOffWithIndependentReviewVerified: true,
      lenderCashRepaymentCustodyVerified: true,
      lenderCashDisbursementCustodyVerified: true,
      loanInterestAndSettlementMatched: true,
      loanRepaymentReplayPrevented: true,
      nativeJournalsBalanced: true,
      actualMakerAndCheckerAttributed: true,
      messagesSent: 0,
      externalPaymentTransfers: 0,
      limitation:
        'Disposable default tenant only; teller closes, two-tenant provisioning, hosted operation and supplied SACCO figures still require separate acceptance.',
    }),
  );
} finally {
  try {
    if (oldPostingJob)
      await root.request('PUT', `jobs/${oldPostingJob.jobId}`, {
        active: oldPostingJob.active,
      });
    if (oldPermissionSettings)
      await root.request('PUT', 'permissions', {
        permissions: oldPermissionSettings,
      });
    if (oldConfiguration)
      await root.request('PUT', `configurations/${oldConfiguration.id}`, {
        enabled: oldConfiguration.enabled,
      });
  } finally {
    await app.close();
  }
  // Financial records and their audit actors are deliberately retained in the
  // disposable CI engine. Never delete posted accounts or journals as cleanup.
}
