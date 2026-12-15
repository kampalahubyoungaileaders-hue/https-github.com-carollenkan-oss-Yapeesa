import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import pg from 'pg';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LoanMigrationJournal } from '../apps/api/src/loan-migration-journal.ts';
import { Fineract, fineractMinor } from '../apps/api/src/fineract.ts';
import { encryptTenantPassword } from '../apps/api/src/fineract-tenant-format.ts';
import {
  lenderProduct,
  lenderTemplate,
} from '../apps/api/src/lender-template.ts';
import {
  planOpeningBalances,
  verifyOpeningJournal,
} from '../apps/api/src/opening-balances.ts';
import {
  importSavingsOpening,
  prepareSavingsOpening,
} from '../apps/api/src/savings-opening-import.ts';
import {
  importShareOpening,
  prepareShareOpening,
} from '../apps/api/src/share-opening-import.ts';
import {
  importLoanOpening,
  prepareLoanOpening,
} from '../apps/api/src/loan-opening-import.ts';
import { localStaffPassword } from './fineract-test-credentials.mjs';

// Phase 5 operator spike. Only fresh randomly named tenants in the exact local
// Compose database are supported. No hosted endpoint or customer export input.
assert.equal(process.env.FINERACT_LOCAL_TENANT_PROOF, '1');
assert(process.env.FINERACT_DB_PASSWORD);
const tenantMaster = process.env.FINERACT_TENANT_MASTER_PASSWORD || 'fineract';
const compose = [
  'compose',
  '--env-file',
  '.env',
  '-f',
  'infra/fineract/docker-compose.yml',
];
const endpoint = {
  url: 'https://127.0.0.1:8443/fineract-provider/api/v1/',
  localTest: true,
};
const bootstrap = {
  username: process.env.FINERACT_LOCAL_ADMIN_USER ?? 'mifos',
  password: process.env.FINERACT_LOCAL_ADMIN_PASSWORD ?? 'password',
};
const suffix = randomBytes(8).toString('hex');
const plans = ['a', 'b'].map((letter) => ({
  identifier: `yp_probe_${letter}_${suffix}`,
  database: `yp_probe_${letter}_${suffix}`,
  role: `yp_probe_${letter}_${suffix}`,
  password: randomBytes(32).toString('base64url'),
  name: `Disposable lender ${letter}`,
  timezone: 'Africa/Kampala',
  roleCreated: false,
  databaseCreated: false,
  registered: false,
}));
let stage = 'scope',
  engineId,
  admin,
  sourceConfig,
  engineStopped = false;
const clients = new Set();
function command(args) {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = [];
    let size = 0;
    child.stdout.on('data', (chunk) => {
      size += chunk.length;
      if (size > 4 * 1024 * 1024) child.kill();
      else chunks.push(chunk);
    });
    child.stderr.resume();
    child.on('error', () =>
      reject(new Error(`Local Docker unavailable at ${stage}`)),
    );
    child.on('close', (code) =>
      code === 0
        ? resolve(Buffer.concat(chunks))
        : reject(new Error(`Local Docker operation failed at ${stage}`)),
    );
  });
}
const ident = (name) => {
  assert(/^yp_probe_[ab]_[a-f0-9]{16}$/.test(name));
  return `"${name}"`;
};
const literal = (value) => "'" + value.replaceAll("'", "''") + "'";
async function connect(config) {
  const client = new pg.Client({ ...config, connectionTimeoutMillis: 5000 });
  await client.connect();
  clients.add(client);
  return client;
}
async function native(client, method, path, body, requestId) {
  try {
    return await client.request(method, path, body, requestId);
  } catch (error) {
    console.error(
      `Native tenant failure at ${stage}: ${error.code ?? 'FAILED'} fields=${error.fields?.join(',') ?? ''}`,
    );
    throw new Error(
      `Native tenant contract failed at ${stage}: ${error.code ?? 'FAILED'} fields=${error.fields?.join(',') ?? ''}`,
      { cause: error },
    );
  }
}
const resource = (value) => {
  assert.match(value.resourceId, /^[1-9]\d*$/);
  return value.resourceId;
};
async function stop() {
  engineStopped = true;
  await command([...compose, 'stop', 'fineract']);
}
async function start() {
  await command([...compose, 'start', 'fineract']);
  engineStopped = false;
}
async function ready() {
  const client = new Fineract(endpoint, 'default', bootstrap),
    deadline = Date.now() + 300000;
  while (Date.now() < deadline) {
    if (
      (await command(['inspect', '--format', '{{.State.Running}}', engineId]))
        .toString()
        .trim() !== 'true'
    )
      throw new Error(`Native engine exited during ${stage}`);
    try {
      await client.request('GET', 'offices');
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }
  throw new Error(`Native tenant migrations did not become ready at ${stage}`);
}
const migrationCutoff = '2026-11-02';
const terms = {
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
  interestCalculationPeriodType: '1',
  transactionProcessingStrategyCode: 'mifos-standard-strategy',
  daysInMonthType: '1',
  daysInYearType: '1',
  accountingRule: '2',
  isInterestRecalculationEnabled: false,
  charges: [],
}; // Explicit disposable terms, never customer product defaults.
async function applyTemplate(client) {
  const journals = await native(
    client,
    'GET',
    'journalentries?limit=1&offset=0',
  );
  assert.equal(journals.totalFilteredRecords, '0');
  assert.equal((await native(client, 'GET', 'loanproducts')).length, 0);
  const currencies = await native(client, 'GET', 'currencies');
  const selected = currencies.selectedCurrencyOptions.map((row) => row.code);
  if (!selected.includes(terms.currencyCode))
    await native(client, 'PUT', 'currencies', {
      currencies: [...selected, terms.currencyCode],
    });
  const accounts = {},
    products = {},
    roles = {};
  for (const account of lenderTemplate.accounts)
    accounts[account.key] = resource(
      await native(client, 'POST', 'glaccounts', {
        name: account.name,
        glCode: account.code,
        type: account.type,
        usage: '1',
        manualEntriesAllowed: true,
      }),
    );
  for (const product of lenderTemplate.products) {
    const id = resource(
      await native(
        client,
        'POST',
        'loanproducts',
        lenderProduct(product.key, terms, accounts),
      ),
    );
    const saved = await native(client, 'GET', `loanproducts/${id}`);
    assert.equal(saved.interestType.id, product.interestType);
    assert.equal(saved.currency.code, terms.currencyCode);
    assert.equal(saved.currency.decimalPlaces, terms.digitsAfterDecimal);
    assert.equal(
      fineractMinor(saved.principal, Number(terms.digitsAfterDecimal)),
      fineractMinor(terms.principal, Number(terms.digitsAfterDecimal)),
    );
    assert.equal(saved.numberOfRepayments, terms.numberOfRepayments);
    assert.equal(saved.repaymentEvery, terms.repaymentEvery);
    assert.equal(saved.accountingRule.id, terms.accountingRule);
    assert.equal(
      saved.transactionProcessingStrategyCode,
      terms.transactionProcessingStrategyCode,
    );
    assert.match(saved.interestRatePerPeriod, /^1(?:\.0+)?$/);
    products[product.key] = id;
  }
  for (const role of lenderTemplate.roles) {
    const id = resource(
      await native(client, 'POST', 'roles', {
        name: `Yapesa ${role.key}`,
        description: lenderTemplate.version,
      }),
    );
    const catalogue = await native(client, 'GET', `roles/${id}/permissions`);
    const available = new Set(catalogue.permissionUsageData.map((p) => p.code));
    for (const code of role.permissions)
      assert(
        available.has(code),
        `Pinned template permission missing: ${code}`,
      );
    await native(client, 'PUT', `roles/${id}/permissions`, {
      permissions: Object.fromEntries(role.permissions.map((p) => [p, true])),
    });
    const configured = await native(client, 'GET', `roles/${id}/permissions`);
    assert.deepEqual(
      configured.permissionUsageData
        .filter((p) => p.selected)
        .map((p) => p.code)
        .sort(),
      [...role.permissions].sort(),
    );
    roles[role.key] = id;
  }
  const config = await native(client, 'GET', 'configurations');
  const makerChecker = config.globalConfiguration.find(
    (row) => row.name === 'maker-checker',
  );
  assert(makerChecker);
  await native(client, 'PUT', 'permissions', {
    permissions: Object.fromEntries(
      lenderTemplate.nativeCheckedActions.map((p) => [p, true]),
    ),
  });
  return { accounts, products, roles, makerCheckerId: makerChecker.id };
}

async function openingJournalRows(client) {
  return (
    await client.query(`
    select id::text, account_id::text account, office_id::text office,
      currency_code currency, entry_date::text "date", transaction_id "transaction",
      case type_enum when 2 then 'debit' when 1 then 'credit' end side,
      amount::text, manual_entry manual, reversed, savings_transaction_id::text savings,
      share_transaction_id::text share, loan_transaction_id::text loan,
      to_jsonb(j)::text snapshot
    from acc_gl_journal_entry j order by j.id
  `)
  ).rows;
}
async function rehearseOpeningBalances(
  plan,
  bridge,
  shareBridge,
  loanBridge,
  interestLoanBridge,
  decliningLoanBridge,
  feeLoanBridge,
) {
  const { operator, office, accounts } = plan;
  const contraId = resource(
    await native(operator, 'POST', 'glaccounts', {
      name: 'Synthetic Opening Balance Clearing',
      glCode: 'YP399',
      type: '3',
      usage: '1',
      manualEntriesAllowed: true,
    }),
  );
  await native(operator, 'POST', 'financialactivityaccounts', {
    financialActivityId: '300',
    glAccountId: contraId,
  });

  const opening = planOpeningBalances({
    officeId: office,
    contraId,
    currencyCode: terms.currencyCode,
    digits: 2,
    transactionDate: migrationCutoff,
    controls: { debitMinor: '40000025', creditMinor: '40000025' },
    balances: [
      { source: 'CASH', debit: '100000.25', credit: '0' },
      { source: 'CAPITAL', debit: '0', credit: '396180.00' },
      { source: 'SAVINGS-OPENING', debit: '0', credit: '820.25' },
      { source: 'SHARES-OPENING', debit: '0', credit: '3000.00' },
      { source: 'LOANS', debit: '0', credit: '0' },
      { source: 'LOANS-OPENING', debit: '75000', credit: '0' },
      { source: 'INTEREST-LOANS-OPENING', debit: '75000', credit: '0' },
      { source: 'DECLINING-LOANS-OPENING', debit: '75000', credit: '0' },
      { source: 'FEE-LOANS-OPENING', debit: '75000', credit: '0' },
    ],
    mapping: [
      { source: 'CASH', glAccountId: accounts.cash, kind: 'ledger' },
      { source: 'CAPITAL', glAccountId: accounts.capital, kind: 'ledger' },
      { source: 'SAVINGS-OPENING', glAccountId: bridge, kind: 'ledger' },
      { source: 'SHARES-OPENING', glAccountId: shareBridge, kind: 'ledger' },
      { source: 'LOANS', glAccountId: accounts.portfolio, kind: 'subledger' },
      { source: 'LOANS-OPENING', glAccountId: loanBridge, kind: 'ledger' },
      {
        source: 'INTEREST-LOANS-OPENING',
        glAccountId: interestLoanBridge,
        kind: 'ledger',
      },
      {
        source: 'DECLINING-LOANS-OPENING',
        glAccountId: decliningLoanBridge,
        kind: 'ledger',
      },
      {
        source: 'FEE-LOANS-OPENING',
        glAccountId: feeLoanBridge,
        kind: 'ledger',
      },
    ],
  });
  const before = await native(
    operator,
    'GET',
    'journalentries?limit=1&offset=0',
  );
  assert.equal(before.totalFilteredRecords, '0');
  assert.deepEqual(await openingJournalRows(plan.client), []);

  // Only one dispatch in the lifetime of this random tenant. Native opening
  // balance commands can reverse previous journals, so never retry a write.
  // Fineract 1.12 stores idempotency keys in VARCHAR(50). Encode the full
  // digest in 43 base64url characters to preserve its identity.
  const idempotencyKey = Buffer.from(opening.fingerprint, 'hex').toString(
    'base64url',
  );
  const result = await native(
    operator,
    'POST',
    'journalentries?command=defineOpeningBalance',
    opening.journal,
    idempotencyKey,
  );
  const rows = await openingJournalRows(plan.client);
  const proof = verifyOpeningJournal(opening, result.transactionId, rows);
  plan.expectedOpeningJournals = rows.map((row) => row.snapshot);
  return proof;
}

async function rehearseSavingsOpening(plan, bridge) {
  const { operator, office, accounts } = plan;
  const book = await openingJournalRows(plan.client);
  const liability = resource(
    await native(operator, 'POST', 'glaccounts', {
      name: 'Synthetic member savings liability',
      glCode: 'YP215',
      type: '2',
      usage: '1',
      manualEntriesAllowed: true,
    }),
  );
  const transferSuspense = resource(
    await native(operator, 'POST', 'glaccounts', {
      name: 'Synthetic savings transfer suspense',
      glCode: 'YP216',
      type: '2',
      usage: '1',
      manualEntriesAllowed: true,
    }),
  );
  const paymentTypeId = resource(
    await native(operator, 'POST', 'paymenttypes', {
      name: 'Synthetic savings opening only',
      isCashPayment: false,
      position: '1',
    }),
  );
  const productId = resource(
    await native(operator, 'POST', 'savingsproducts', {
      name: 'Synthetic migration savings',
      shortName: 'YPSO',
      currencyCode: 'UGX',
      digitsAfterDecimal: '2',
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
      savingsReferenceAccountId: accounts.cash,
      savingsControlAccountId: liability,
      transfersInSuspenseAccountId: transferSuspense,
      interestOnSavingsAccountId: accounts.expense,
      incomeFromFeeAccountId: accounts.fees,
      incomeFromPenaltyAccountId: accounts.penalties,
      overdraftPortfolioControlId: accounts.cash,
      incomeFromInterestId: accounts.interest,
      writeOffAccountId: accounts.expense,
      locale: 'en',
      paymentChannelToFundSourceMappings: [
        { paymentTypeId, fundSourceAccountId: bridge },
      ],
    }),
  );
  const { members } = plan;
  const cutoff = migrationCutoff;
  const input = {
    tenant: plan.identifier,
    namespace: 'synthetic-savings-opening',
    officeId: office,
    productId,
    paymentTypeId,
    bridgeId: bridge,
    liabilityId: liability,
    currency: 'UGX',
    digits: 2,
    cutoff,
    expectedTotalMinor: '82025',
    rows: [
      {
        sourceRef: 'refA',
        clientId: members[0],
        status: 'active',
        amount: '775.15',
      },
      {
        sourceRef: 'refB',
        clientId: members[1],
        status: 'active',
        amount: '45.10',
      },
      {
        sourceRef: 'refC',
        clientId: members[1],
        status: 'active',
        amount: '0.00',
      },
    ],
  };
  const prepared = prepareSavingsOpening(input);
  const engine = {
    tenant: plan.identifier,
    request: (...args) => native(operator, ...args),
  };
  const result = await importSavingsOpening(
    engine,
    input,
    prepared.fingerprint,
  );
  const after = await openingJournalRows(plan.client);
  assert.deepEqual(after.slice(0, book.length), book);
  const journals = after.slice(book.length);
  const expected = result.receipts
    .flatMap((receipt) =>
      receipt.transactionId
        ? [
            [receipt.transactionId, bridge, 'debit', receipt.balanceMinor],
            [receipt.transactionId, liability, 'credit', receipt.balanceMinor],
          ]
        : [],
    )
    .map((row) => JSON.stringify(row))
    .sort();
  assert(
    journals.every(
      (row) =>
        row.date === cutoff &&
        row.office === office &&
        row.currency === 'UGX' &&
        row.reversed === false &&
        row.manual === false,
    ),
  );
  assert.deepEqual(
    journals
      .map((row) =>
        JSON.stringify([
          row.savings,
          row.account,
          row.side,
          fineractMinor(row.amount, 2),
        ]),
      )
      .sort(),
    expected,
  );
  const bridgeNet = after
    .filter((row) => row.account === bridge)
    .reduce(
      (sum, row) =>
        sum +
        BigInt(fineractMinor(row.amount, 2)) *
          (row.side === 'debit' ? 1n : -1n),
      0n,
    );
  assert.equal(bridgeNet, 0n);
  // Verify a replay cannot dispatch anything. Compare the whole ledger as well.
  await assert.rejects(
    () =>
      importSavingsOpening(
        {
          tenant: engine.tenant,
          request: (method, ...args) => {
            assert.equal(method, 'GET');
            return engine.request(method, ...args);
          },
        },
        input,
        prepared.fingerprint,
      ),
    /Existing savings import reference/,
  );
  assert.deepEqual(await openingJournalRows(plan.client), after);
  plan.expectedOpeningJournals = after.map((row) => row.snapshot);
  plan.openingSavings = result.receipts;
  return {
    accounts: result.receipts.length,
    totalMinor: result.totalMinor,
    journalRows: journals.length,
  };
}

async function rehearseShareOpening(plan, bridgeId) {
  const { operator, office } = plan;
  const book = await openingJournalRows(plan.client);
  const createLedgerAccount = async (name, glCode, type) =>
    resource(
      await native(operator, 'POST', 'glaccounts', {
        name,
        glCode,
        type,
        usage: '1',
        manualEntriesAllowed: true,
      }),
    );
  const suspenseId = await createLedgerAccount(
    'Synthetic share suspense',
    'YP217',
    '2',
  );
  const equityId = await createLedgerAccount(
    'Synthetic member share capital',
    'YP311',
    '3',
  );
  const productId = resource(
    await native(operator, 'POST', 'products/share', {
      name: 'Synthetic opening shares',
      shortName: 'YPSH',
      description: 'Disposable member share migration proof',
      currencyCode: 'UGX',
      digitsAfterDecimal: '2',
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
      shareReferenceId: bridgeId,
      shareSuspenseId: suspenseId,
      shareEquityId: equityId,
      incomeFromFeeAccountId: plan.accounts.fees,
      locale: 'en',
    }),
  );
  const [first, second] = plan.openingSavings;
  const input = {
    tenant: plan.identifier,
    namespace: 'synthetic-share-opening',
    officeId: office,
    productId,
    bridgeId,
    suspenseId,
    equityId,
    currency: 'UGX',
    digits: 2,
    cutoff: migrationCutoff,
    unitPrice: '1000',
    expectedTotalShares: '3',
    expectedCapitalMinor: '300000',
    rows: [
      {
        sourceRef: 'holdingA',
        clientId: first.clientId,
        savingsId: first.savingsId,
        shares: '2',
        capital: '2000',
      },
      {
        sourceRef: 'holdingB',
        clientId: second.clientId,
        savingsId: second.savingsId,
        shares: '1',
        capital: '1000',
      },
    ],
  };
  const prepared = prepareShareOpening(input);
  const engine = {
    tenant: plan.identifier,
    request: (...args) => native(operator, ...args),
  };
  stage = 'apply and read back synthetic share holdings';
  const result = await importShareOpening(engine, input, prepared.fingerprint);
  stage = 'verify both native share journal pairs and reconcile share capital';
  const after = await openingJournalRows(plan.client);
  assert.deepEqual(after.slice(0, book.length), book);
  const journals = after.slice(book.length);
  const shareTransactions = (
    await plan.client.query(
      'select id::text, account_id::text account from m_share_account_transactions',
    )
  ).rows;
  assert.equal(shareTransactions.length, result.receipts.length);
  const expected = result.receipts
    .flatMap((receipt) => {
      const transaction = shareTransactions.find(
        (row) => row.account === receipt.shareId,
      );
      assert(transaction);
      return [
        [transaction.id, bridgeId, 'debit', receipt.capitalMinor],
        [transaction.id, suspenseId, 'credit', receipt.capitalMinor],
        [transaction.id, suspenseId, 'debit', receipt.capitalMinor],
        [transaction.id, equityId, 'credit', receipt.capitalMinor],
      ];
    })
    .map((row) => JSON.stringify(row))
    .sort();
  assert(
    journals.every(
      (row) =>
        row.date === migrationCutoff &&
        row.office === office &&
        row.currency === 'UGX' &&
        row.reversed === false &&
        row.manual === false,
    ),
  );
  assert.deepEqual(
    journals
      .map((row) =>
        JSON.stringify([
          row.share,
          row.account,
          row.side,
          fineractMinor(row.amount, 2),
        ]),
      )
      .sort(),
    expected,
  );
  const net = (account) =>
    after
      .filter((row) => row.account === account)
      .reduce(
        (total, row) =>
          total +
          BigInt(fineractMinor(row.amount, 2)) *
            (row.side === 'debit' ? 1n : -1n),
        0n,
      );
  assert.equal(net(bridgeId), 0n);
  assert.equal(net(suspenseId), 0n);
  assert.equal(net(equityId), -BigInt(prepared.totalCapitalMinor));
  await assert.rejects(
    () =>
      importShareOpening(
        {
          tenant: engine.tenant,
          request: (method, ...args) => {
            assert.equal(method, 'GET');
            return engine.request(method, ...args);
          },
        },
        input,
        prepared.fingerprint,
      ),
    /Existing share holding/,
  );
  assert.deepEqual(await openingJournalRows(plan.client), after);
  plan.expectedOpeningJournals = after.map((row) => row.snapshot);
  return {
    holdings: result.receipts.length,
    shares: result.totalShares,
    capitalMinor: result.totalCapitalMinor,
    journalRows: journals.length,
  };
}

async function rehearseLoanOpening(plan, bridgeId, mode = 'principal') {
  const interest = mode === 'flat' || mode === 'declining';
  const fee = mode === 'fee';
  const declining = mode === 'declining';
  const { operator, office, accounts, checker, loanMaker } = plan;
  const before = await openingJournalRows(plan.client);
  const portfolioId = accounts.portfolio;
  const chargeId = fee
    ? resource(
        await native(operator, 'POST', 'charges', {
          name: 'Synthetic scheduled loan fee',
          currencyCode: 'UGX',
          amount: '500',
          chargeAppliesTo: '1',
          chargeTimeType: '2',
          chargeCalculationType: '1',
          chargePaymentMode: '0',
          penalty: false,
          active: true,
          locale: 'en',
        }),
      )
    : undefined;
  const productId = resource(
    await native(operator, 'POST', 'loanproducts', {
      ...lenderProduct(
        declining ? 'declining' : 'flat',
        {
          ...terms,
          digitsAfterDecimal: '2',
          interestRatePerPeriod: interest ? '1' : '0',
          numberOfRepayments: '2',
          repaymentFrequencyType: interest ? '2' : '1',
          amortizationType: declining ? '0' : terms.amortizationType,
          ...(chargeId ? { charges: [chargeId] } : {}),
        },
        { ...accounts, cash: bridgeId },
      ),
      name: `Synthetic ${mode} loan migration`,
      shortName: {
        principal: 'YPLO',
        flat: 'YPLI',
        declining: 'YPLD',
        fee: 'YPFE',
      }[mode],
    }),
  );
  const origination = interest ? '2026-11-04' : migrationCutoff;
  const [firstPayment, secondPayment] = interest
    ? ['2026-12-04', '2026-12-07']
    : ['2026-11-09', '2026-11-10'];
  const expectedPrincipal = interest ? '7600000' : fee ? '7550000' : '7500000';
  const secondInterestDue = declining ? '500' : '1000';
  const expectedInterest = declining ? '50000' : '100000';
  const input = {
    tenant: plan.identifier,
    namespace: `synthetic-${mode}-loan-opening`,
    officeId: office,
    productId,
    bridgeId,
    portfolioId,
    currency: 'UGX',
    digits: 2,
    cutoff: secondPayment,
    expectedOutstandingMinor: expectedPrincipal,
    ...(chargeId
      ? {
          fee: {
            chargeId,
            incomeAccountId: accounts.fees,
            amount: '500',
            expectedOutstandingMinor: '0',
          },
        }
      : {}),
    ...(interest
      ? {
          interest: {
            rate: '1',
            ...(declining ? { method: 'declining' } : {}),
            incomeAccountId: accounts.interest,
            expectedOutstandingMinor: expectedInterest,
          },
        }
      : {}),
    rows: [
      {
        sourceRef: 'loanA',
        clientId: plan.members[interest ? 1 : 0],
        disbursedOn: origination,
        principal: '100000',
        outstanding: interest ? '76000' : fee ? '75500' : '75000',
        ...(fee ? { feeDueOn: firstPayment, feeOutstanding: '0' } : {}),
        ...(interest ? { interestOutstanding: secondInterestDue } : {}),
        payments: [
          {
            date: firstPayment,
            amount: '15000',
            ...(interest ? { interestPaid: '1000' } : {}),
            ...(fee ? { feePaid: '500' } : {}),
          },
          {
            date: secondPayment,
            amount: '10000',
            ...(interest ? { interestPaid: '0' } : {}),
            ...(fee ? { feePaid: '0' } : {}),
          },
        ],
        schedule: [
          {
            dueOn: firstPayment,
            due: '50000',
            outstanding: interest ? '26000' : fee ? '25500' : '25000',
            ...(fee ? { feeDue: '500', feeOutstanding: '0' } : {}),
            ...(interest
              ? { interestDue: '1000', interestOutstanding: '0' }
              : {}),
          },
          {
            dueOn: interest ? '2027-01-04' : '2026-11-16',
            due: '50000',
            outstanding: '50000',
            ...(fee ? { feeDue: '0', feeOutstanding: '0' } : {}),
            ...(interest
              ? {
                  interestDue: secondInterestDue,
                  interestOutstanding: secondInterestDue,
                }
              : {}),
          },
        ],
      },
    ],
  };
  const prepared = prepareLoanOpening(input);
  assert.equal(prepared.bridgeMinor, '7500000');
  const maker = {
    tenant: plan.identifier,
    request: async (...args) => {
      const response = await native(loanMaker, ...args);
      if (
        interest &&
        args[0] === 'GET' &&
        /^loans\/\d+\?associations=all$/.test(args[1])
      ) {
        stage = `verify synthetic interest loan (${response.transactions?.map((row) => row.type.id).join(',') ?? 'no transactions'})`;
      }
      return response;
    },
  };
  const approver = {
    tenant: plan.identifier,
    request: (...args) => native(checker, ...args),
  };
  const stateDirectory = await mkdtemp(join(tmpdir(), 'yapesa-loan-cursor-'));
  const stateFile = join(stateDirectory, 'migration.sqlite');
  const scope = {
    instance: 'local-proof',
    tenant: plan.identifier,
    maker: plan.loanMakerId,
    checker: plan.loanCheckerId,
  };
  let approvals = 0;
  const countedApprover = {
    ...approver,
    request: (...args) => {
      if (args[0] === 'POST') approvals++;
      return approver.request(...args);
    },
  };
  const interrupted = new LoanMigrationJournal(stateFile, scope);
  let result;
  try {
    await assert.rejects(
      () =>
        importLoanOpening(maker, countedApprover, input, prepared.fingerprint, {
          tenant: scope.tenant,
          bind: interrupted.bind.bind(interrupted),
          get: interrupted.get.bind(interrupted),
          dispatch: async (step, send) => {
            const acknowledgement = await interrupted.dispatch(step, send);
            if (step.action === 'disbursement:check')
              throw new Error(
                'Synthetic interruption after saved disbursement',
              );
            return acknowledgement;
          },
        }),
      /Synthetic interruption after saved disbursement/,
    );
    assert.equal(approvals, 3);
  } finally {
    interrupted.close();
  }
  const recovered = new LoanMigrationJournal(stateFile, scope);
  try {
    result = await importLoanOpening(
      maker,
      countedApprover,
      input,
      prepared.fingerprint,
      recovered,
    );
    const previous = approvals;
    const again = await importLoanOpening(
      {
        ...maker,
        request: (method, path, ...args) => {
          assert(
            method === 'GET' || path === 'loans?command=calculateLoanSchedule',
          );
          return maker.request(method, path, ...args);
        },
      },
      countedApprover,
      input,
      prepared.fingerprint,
      recovered,
    );
    assert.deepEqual(again, result);
    assert.equal(approvals, previous);
  } finally {
    recovered.close();
    await rm(stateDirectory, { recursive: true, force: true });
  }
  assert.equal(approvals, 5);
  const [loan] = result.receipts;
  const after = await openingJournalRows(plan.client);
  assert.deepEqual(after.slice(0, before.length), before);
  const posted = after.slice(before.length);
  assert(
    posted.every(
      (row) =>
        row.office === office &&
        row.currency === 'UGX' &&
        row.reversed === false &&
        row.manual === false,
    ),
  );
  const expected = [
    [loan.disbursementId, portfolioId, 'debit', '10000000', origination],
    [loan.disbursementId, bridgeId, 'credit', '10000000', origination],
    [loan.repayments[0], bridgeId, 'debit', '1500000', firstPayment],
    [
      loan.repayments[0],
      portfolioId,
      'credit',
      interest ? '1400000' : fee ? '1450000' : '1500000',
      firstPayment,
    ],
    [loan.repayments[1], bridgeId, 'debit', '1000000', secondPayment],
    [loan.repayments[1], portfolioId, 'credit', '1000000', secondPayment],
    ...(interest
      ? [
          [
            loan.repayments[0],
            accounts.interest,
            'credit',
            '100000',
            firstPayment,
          ],
        ]
      : []),
    ...(fee
      ? [[loan.repayments[0], accounts.fees, 'credit', '50000', firstPayment]]
      : []),
  ];
  const keys = (rows) => rows.map((row) => JSON.stringify(row)).sort();
  assert.deepEqual(
    keys(
      posted.map((row) => [
        row.loan,
        row.account,
        row.side,
        fineractMinor(row.amount, 2),
        row.date,
      ]),
    ),
    keys(expected),
  );
  const balance = (account, rows = after) =>
    rows
      .filter((row) => row.account === account)
      .reduce(
        (sum, row) =>
          sum +
          BigInt(fineractMinor(row.amount, 2)) *
            (row.side === 'debit' ? 1n : -1n),
        0n,
      );
  assert.equal(balance(bridgeId), 0n);
  assert.equal(
    balance(portfolioId) - balance(portfolioId, before),
    BigInt(expectedPrincipal),
  );
  if (interest) {
    assert.equal(
      balance(accounts.interest) - balance(accounts.interest, before),
      -100000n,
    );
    assert.equal(result.totalInterestOutstandingMinor, expectedInterest);
  }
  if (fee) {
    assert.equal(
      balance(accounts.fees) - balance(accounts.fees, before),
      -50000n,
    );
    assert.equal(result.totalFeeOutstandingMinor, '0');
  }
  assert.deepEqual(await openingJournalRows(plan.client), after);
  plan.expectedOpeningJournals = after.map((row) => row.snapshot);
  return {
    loans: result.receipts.length,
    partialRepayments: loan.repayments.length,
    resumedAfterAcknowledgedDisbursement: true,
    outstandingMinor: result.totalOutstandingMinor,
    ...(interest
      ? { interestOutstandingMinor: result.totalInterestOutstandingMinor }
      : {}),
    ...(fee
      ? {
          feePaidMinor: '50000',
          feeOutstandingMinor: result.totalFeeOutstandingMinor,
        }
      : {}),
    approvals,
    journalRows: posted.length,
  };
}

try {
  const id = (await command([...compose, 'ps', '-q', 'db'])).toString().trim();
  assert(/^[a-f0-9]{12,64}$/.test(id));
  const info = JSON.parse((await command(['inspect', id])).toString())[0];
  assert.equal(
    info.Config.Labels['com.docker.compose.project'],
    'yapesa-fineract',
  );
  assert.equal(info.Config.Labels['com.docker.compose.service'], 'db');
  const networks = Object.values(info.NetworkSettings.Networks);
  assert.equal(networks.length, 1);
  assert(/^\d+\.\d+\.\d+\.\d+$/.test(networks[0].IPAddress));
  sourceConfig = {
    host: networks[0].IPAddress,
    port: 5432,
    user: 'fineract',
    password: process.env.FINERACT_DB_PASSWORD,
  };
  engineId = (await command([...compose, 'ps', '-q', 'fineract']))
    .toString()
    .trim();
  assert(/^[a-f0-9]{12,64}$/.test(engineId));
  const engineInfo = JSON.parse(
    (await command(['inspect', engineId])).toString(),
  )[0];
  assert.equal(
    engineInfo.Config.Labels['com.docker.compose.service'],
    'fineract',
  );
  assert.equal(
    engineInfo.Config.Labels['com.docker.compose.project'],
    'yapesa-fineract',
  );
  const environment = new Map(
    engineInfo.Config.Env.map((entry) => {
      const split = entry.indexOf('=');
      return [entry.slice(0, split), entry.slice(split + 1)];
    }),
  );
  // Compare privately; assertions must never print key values.
  assert(
    (environment.get('FINERACT_DEFAULT_TENANTDB_MASTER_PASSWORD') ??
      'fineract') === tenantMaster,
    'Tenant master setting differs from the running local engine',
  );
  stage = 'wait for the native tenant registry';
  await ready();
  admin = await connect({ ...sourceConfig, database: 'fineract_tenants' });
  // Suppress statement/parameter logging for this private operator session.
  await admin.query(
    "set log_statement='none'; set log_min_error_statement='panic'; set log_parameter_max_length_on_error=0",
  );
  const master = (
    await admin.query(
      "select c.master_password_hash from tenants t join tenant_server_connections c on c.id=t.oltp_id where t.identifier='default'",
    )
  ).rows;
  assert.equal(master.length, 1);
  assert(/^\$2[aby]\$/.test(master[0].master_password_hash));
  stage = 'pause engine for tenant registration';
  await stop();
  for (const plan of plans) {
    stage = 'create isolated tenant database';
    const collision = await admin.query(
      'select 1 from pg_database where datname=$1 union all select 1 from pg_roles where rolname=$1 union all select 1 from tenants where identifier=$1',
      [plan.database],
    );
    assert.equal(collision.rowCount, 0, 'Refuse existing operator resource');
    await admin.query(
      `create role ${ident(plan.role)} login nosuperuser nocreatedb nocreaterole noreplication nobypassrls password ${literal(plan.password)}`,
    );
    plan.roleCreated = true;
    await admin.query(
      `create database ${ident(plan.database)} owner ${ident(plan.role)} template template0`,
    );
    plan.databaseCreated = true;
    await admin.query(
      `revoke all on database ${ident(plan.database)} from public`,
    );
    const encrypted = encryptTenantPassword(tenantMaster, plan.password);
    await admin.query('begin');
    try {
      await admin.query(
        "select pg_advisory_xact_lock(hashtextextended('yapesa-local-tenant-provision',0))",
      );
      const connection = (
        await admin.query(
          'select (coalesce(max(id),0)+1)::text id from tenant_server_connections',
        )
      ).rows[0].id;
      const tenant = (
        await admin.query(
          'select (coalesce(max(id),0)+1)::text id from tenants',
        )
      ).rows[0].id;
      await admin.query(
        `insert into tenant_server_connections(id,schema_server,schema_name,schema_server_port,schema_username,schema_password,master_password_hash,
        pool_initial_size,pool_max_active,pool_min_idle,pool_max_idle,readonly_schema_server,readonly_schema_name,readonly_schema_server_port,readonly_schema_username,readonly_schema_password)
        values($1,'db',$2,'5432',$3,$4,$5,1,4,1,2,'db',$2,'5432',$3,$4)`,
        [
          connection,
          plan.database,
          plan.role,
          encrypted,
          master[0].master_password_hash,
        ],
      );
      await admin.query(
        'insert into tenants(id,identifier,name,timezone_id,oltp_id,report_id) values($1,$2,$3,$4,$5,$5)',
        [tenant, plan.identifier, plan.name, plan.timezone, connection],
      );
      await admin.query('commit');
      plan.registered = true;
    } catch {
      await admin.query('rollback');
      throw new Error(`Native registry registration failed at ${stage}`);
    }
  }
  stage = 'run native tenant migrations';
  await start();
  await ready();
  for (const [index, plan] of plans.entries()) {
    stage = 'apply explicit lender template';
    let operator = new Fineract(endpoint, plan.identifier, bootstrap);
    const auth = await native(operator, 'POST', 'authentication', {
      ...bootstrap,
    });
    assert(auth.userId);
    const operatorPassword = localStaffPassword();
    await native(operator, 'PUT', `users/${auth.userId}`, {
      password: operatorPassword,
      repeatPassword: operatorPassword,
    });
    operator = new Fineract(endpoint, plan.identifier, {
      username: bootstrap.username,
      password: operatorPassword,
    });
    const offices = await native(operator, 'GET', 'offices'),
      office = offices[0].id;
    const clientId = resource(
      await native(operator, 'POST', 'clients', {
        officeId: office,
        firstname: 'Local',
        lastname: index === 0 ? 'TenantAlpha' : 'TenantBeta',
        legalFormId: '1',
        submittedOnDate: '2026-11-01',
        dateFormat: 'yyyy-MM-dd',
        locale: 'en',
        active: false,
      }),
    );
    const applied = await applyTemplate(operator);
    const credentials = {
      username: `probe_staff_${suffix}`,
      password: localStaffPassword(),
    };
    const makerRoles = [applied.roles.loan_officer];
    if (index === 0) {
      const roleId = resource(
        await native(operator, 'POST', 'roles', {
          name: 'Synthetic loan migration maker',
          description: 'Fixture approval and disbursement submission',
        }),
      );
      await native(operator, 'PUT', `roles/${roleId}/permissions`, {
        permissions: {
          APPROVE_LOAN: true,
          DISBURSE_LOAN: true,
          READ_JOURNALENTRY: true,
        },
      });
      makerRoles.push(roleId);
      plan.loanMaker = new Fineract(endpoint, plan.identifier, credentials);
    }
    const makerUser = await native(operator, 'POST', 'users', {
      username: credentials.username,
      firstname: 'Local',
      lastname: 'TenantStaff',
      email: `probe${index}@example.invalid`,
      officeId: office,
      roles: makerRoles,
      password: credentials.password,
      repeatPassword: credentials.password,
      sendPasswordToEmail: false,
      isSelfServiceUser: false,
      passwordNeverExpires: true,
    });
    if (index === 0) {
      const review = {
        username: `probe_check_${suffix}`,
        password: localStaffPassword(),
      };
      const checkerUser = await native(operator, 'POST', 'users', {
        ...review,
        firstname: 'Synthetic',
        lastname: 'LoanChecker',
        email: 'loan-checker@example.invalid',
        officeId: office,
        roles: [applied.roles.manager],
        repeatPassword: review.password,
        sendPasswordToEmail: false,
        isSelfServiceUser: false,
        passwordNeverExpires: true,
      });
      plan.loanMakerId = resource(makerUser);
      plan.loanCheckerId = resource(checkerUser);
      plan.checker = new Fineract(endpoint, plan.identifier, review);
      plan.members = [];
      for (const name of ['Alpha', 'Beta']) {
        plan.members.push(
          resource(
            await native(operator, 'POST', 'clients', {
              officeId: office,
              legalFormId: '1',
              firstname: 'Synthetic',
              lastname: name,
              active: true,
              activationDate: migrationCutoff,
              submittedOnDate: migrationCutoff,
              dateFormat: 'yyyy-MM-dd',
              locale: 'en',
            }),
          ),
        );
      }
    }
    await native(operator, 'PUT', `configurations/${applied.makerCheckerId}`, {
      enabled: true,
    });
    const enabledConfig = await native(operator, 'GET', 'configurations');
    assert.equal(
      enabledConfig.globalConfiguration.find(
        (row) => row.name === 'maker-checker',
      )?.enabled,
      true,
    );
    const checked = await native(
      operator,
      'GET',
      'permissions?makerCheckerable=true',
    );
    for (const code of lenderTemplate.nativeCheckedActions)
      assert.equal(checked.find((p) => p.code === code)?.selected, true);
    if (index === 0)
      Object.assign(plan, { operator, office, accounts: applied.accounts });
    plan.credentials = credentials;
    plan.clientId = clientId;
    const own = await native(
      new Fineract(endpoint, plan.identifier, credentials),
      'GET',
      `clients/${clientId}`,
    );
    assert.equal(own.lastname, index === 0 ? 'TenantAlpha' : 'TenantBeta');
    plan.client = await connect({
      ...sourceConfig,
      database: plan.database,
      user: plan.role,
      password: plan.password,
    });
    const rights = (
      await admin.query(
        'select rolsuper,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls from pg_roles where rolname=$1',
        [plan.role],
      )
    ).rows[0];
    assert(Object.values(rights).every((value) => value === false));
    assert.equal(
      (await plan.client.query('select current_database() name')).rows[0].name,
      plan.database,
    );
  }
  stage = 'prove native and database tenant isolation';
  assert.equal(
    plans[0].clientId,
    plans[1].clientId,
    'Use overlapping native IDs to test tenant separation',
  );
  for (const [own, foreign] of [
    [plans[0], plans[1]],
    [plans[1], plans[0]],
  ]) {
    await assert.rejects(
      () =>
        new Fineract(endpoint, foreign.identifier, own.credentials).request(
          'GET',
          'clients',
        ),
      { code: 'FINERACT_CREDENTIALS_REJECTED' },
    );
    const wrong = new pg.Client({
      ...sourceConfig,
      database: foreign.database,
      user: own.role,
      password: own.password,
    });
    try {
      await assert.rejects(() => wrong.connect(), { code: '42501' });
    } finally {
      await wrong.end().catch(() => {});
    }
    const registry = await connect({
      ...sourceConfig,
      database: 'fineract_tenants',
      user: own.role,
      password: own.password,
    });
    try {
      await assert.rejects(
        () => registry.query('select 1 from tenant_server_connections limit 1'),
        { code: '42501' },
      );
    } finally {
      await registry.end();
      clients.delete(registry);
    }
    const journals = (
      await own.client.query(
        'select count(*)::text count from acc_gl_journal_entry',
      )
    ).rows[0].count;
    assert.equal(
      journals,
      '0',
      'Each tenant must have an empty ledger before the opening-balance rehearsal',
    );
  }
  stage = 'reconcile native opening balances in the first disposable tenant';
  const bridge = resource(
    await native(plans[0].operator, 'POST', 'glaccounts', {
      name: 'Synthetic savings import bridge',
      glCode: 'YP118',
      type: '1',
      usage: '1',
      manualEntriesAllowed: true,
    }),
  );
  const shareBridge = resource(
    await native(plans[0].operator, 'POST', 'glaccounts', {
      name: 'Synthetic member share migration bridge',
      glCode: 'YP119',
      type: '1',
      usage: '1',
      manualEntriesAllowed: true,
    }),
  );
  const loanBridge = resource(
    await native(plans[0].operator, 'POST', 'glaccounts', {
      name: 'Synthetic loan migration bridge',
      glCode: 'YP120',
      type: '1',
      usage: '1',
      manualEntriesAllowed: true,
    }),
  );
  const interestLoanBridge = resource(
    await native(plans[0].operator, 'POST', 'glaccounts', {
      name: 'Synthetic flat-interest loan migration bridge',
      glCode: 'YP121',
      type: '1',
      usage: '1',
      manualEntriesAllowed: true,
    }),
  );
  const decliningLoanBridge = resource(
    await native(plans[0].operator, 'POST', 'glaccounts', {
      name: 'Synthetic declining-balance loan migration bridge',
      glCode: 'YP122',
      type: '1',
      usage: '1',
      manualEntriesAllowed: true,
    }),
  );
  const feeLoanBridge = resource(
    await native(plans[0].operator, 'POST', 'glaccounts', {
      name: 'Synthetic scheduled-fee loan migration bridge',
      glCode: 'YP123',
      type: '1',
      usage: '1',
      manualEntriesAllowed: true,
    }),
  );
  const openingProof = await rehearseOpeningBalances(
    plans[0],
    bridge,
    shareBridge,
    loanBridge,
    interestLoanBridge,
    decliningLoanBridge,
    feeLoanBridge,
  );
  stage = 'reconcile member savings and native opening journals';
  const savingsOpeningProof = await rehearseSavingsOpening(plans[0], bridge);
  stage = 'configure synthetic share migration';
  const shareOpeningProof = await rehearseShareOpening(plans[0], shareBridge);
  stage = 'replay and reconcile the synthetic loan book';
  const loanOpeningProof = await rehearseLoanOpening(plans[0], loanBridge);
  stage = 'replay and reconcile the flat-interest loan book';
  const interestLoanProof = await rehearseLoanOpening(
    plans[0],
    interestLoanBridge,
    'flat',
  );
  stage = 'replay and reconcile the declining-balance loan book';
  const decliningLoanProof = await rehearseLoanOpening(
    plans[0],
    decliningLoanBridge,
    'declining',
  );
  stage = 'replay and reconcile the scheduled-fee loan book';
  const feeLoanProof = await rehearseLoanOpening(
    plans[0],
    feeLoanBridge,
    'fee',
  );
  assert.deepEqual(await openingJournalRows(plans[1].client), []);
  console.log(
    JSON.stringify({
      proof: 'local-named-tenants-and-lender-template',
      fineractVersion: '1.12.0',
      tenants: 2,
      separateDatabasesAndRestrictedRoles: true,
      nativeMigrationsApplied: true,
      nativeCrossTenantLoginRejected: true,
      crossDatabaseConnectRejected: true,
      overlappingClientIdsIsolated: true,
      cashChartAndTwoLoanProductsVerified: true,
      exactRestrictedNativeRolesVerified: true,
      nativeMakerCheckerConfigured: true,
      template: lenderTemplate.version,
      templateHash: createHash('sha256')
        .update(JSON.stringify(lenderTemplate))
        .digest('hex'),
      syntheticOpeningBalanceReconciled: openingProof,
      syntheticSavingsOpeningReconciled: savingsOpeningProof,
      syntheticShareOpeningReconciled: shareOpeningProof,
      syntheticLoanOpeningReconciled: loanOpeningProof,
      syntheticInterestLoanOpeningReconciled: interestLoanProof,
      syntheticDecliningLoanOpeningReconciled: decliningLoanProof,
      syntheticFeeLoanOpeningReconciled: feeLoanProof,
      otherTenantLedgerUnchanged: true,
      messagesSent: 0,
      paidResourcesCreated: 0,
      limitation:
        'Local privileged operator spike; hosted worker, durable provisioning/reconciliation, Yapesa organisation binding and self-serve onboarding remain required. Fixture loan terms are not customer defaults.',
    }),
  );
} catch (error) {
  // Never relay SQL, ciphertext, passwords or upstream response bodies.
  console.error(
    `Tenant acceptance failed at ${stage}; ${error.code ?? error.name ?? 'FAILED'}`,
  );
  console.error(
    (error.stack ?? '')
      .split('\n')
      .filter((line) => line.trim().startsWith('at '))
      .slice(0, 4)
      .join('\n'),
  );
  process.exitCode = 1;
} finally {
  for (const client of clients)
    if (client !== admin) await client.end().catch(() => {});
  try {
    if (admin && plans.some((plan) => plan.roleCreated || plan.registered)) {
      stage = 'remove only this proof configuration';
      await stop();
      for (const plan of plans) {
        if (plan.databaseCreated) {
          const check = await connect({
            ...sourceConfig,
            database: plan.database,
          });
          try {
            const exists = (
              await check.query(
                "select to_regclass('public.acc_gl_journal_entry') present",
              )
            ).rows[0].present;
            if (exists)
              assert(
                JSON.stringify(
                  (await openingJournalRows(check)).map((row) => row.snapshot),
                ) === JSON.stringify(plan.expectedOpeningJournals ?? []),
                'Preserve unexpected financial records',
              );
          } finally {
            await check.end();
            clients.delete(check);
          }
        }
        if (plan.registered) {
          await admin.query('begin');
          const removed = await admin.query(
            'delete from tenants where identifier=$1 returning oltp_id,report_id',
            [plan.identifier],
          );
          assert.equal(removed.rowCount, 1);
          assert.equal(removed.rows[0].oltp_id, removed.rows[0].report_id);
          const connectionRemoved = await admin.query(
            'delete from tenant_server_connections where id=$1 and schema_name=$2 and schema_username=$3',
            [removed.rows[0].oltp_id, plan.database, plan.role],
          );
          assert.equal(connectionRemoved.rowCount, 1);
          await admin.query('commit');
        }
        if (plan.databaseCreated)
          await admin.query(`drop database ${ident(plan.database)}`);
        if (plan.roleCreated)
          await admin.query(`drop role ${ident(plan.role)}`);
      }
    }
  } finally {
    if (admin) await admin.end().catch(() => {});
    if (engineStopped) {
      await start();
      await ready();
    }
  }
}
