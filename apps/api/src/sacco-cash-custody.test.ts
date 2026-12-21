import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewCashierDay } from './sacco-cashier-day.js';
import {
  allowedCashierDayReport,
  cashierDayReport,
  cashCloseContract,
  cashCloseReport,
  cashCustodyReport,
  readCashierDayRows,
  cashCustodyResult,
  readCashCustody,
  scopedCashCustody,
} from './sacco-cash-custody.js';
const fixture = {
  source: 'savings',
  transaction_id: '9007199254740993',
  account_id: '77',
  currency: 'UGX',
  day: '2026-12-08',
  amount: '100000.000000',
  reversed: 'false',
  cash_payment: 'true',
  transferred: 'false',
  action: 'DEPOSIT',
  cashier_id: '12',
  drawer_staff: '22',
  assignment_start: '2026-12-08',
  assignment_end: '2026-12-08',
  audit_id: '88',
  command_status: '1',
  http_status: '200',
  resource_id: '9007199254740993',
  subresource_id: null,
  native_account: '77',
  result_resource: '9007199254740993',
  result_subresource: null,
  result_account: '77',
  maker_id: '33',
  maker_staff: '22',
  maker_name: 'Synthetic Maker',
  checker_id: '44',
  checker_name: 'Synthetic Checker',
  transaction_creator: '44',
};
const raw = (change: Record<string, string | null> = {}) => ({
  columnHeaders: Object.keys(fixture).map((columnName) => ({ columnName })),
  data: [{ row: Object.values({ ...fixture, ...change }) }],
});
const denied = (change: Record<string, string | null>) =>
  assert.throws(
    () =>
      cashCustodyResult(raw(change), 'savings', fixture.transaction_id, '12'),
    { code: 'SACCO_CASH_CUSTODY_UNVERIFIED' },
  );
test('cashier day review totals original-maker cash and marks incomplete coverage', async () => {
  const identity = {
    teller: '10',
    cashier: '12',
    staff: '22',
    currency: 'UGX',
    day: fixture.day,
  };
  const row = (patch: Record<string, string | null>) => raw(patch).data[0]!;
  const report = {
    ...raw(),
    data: [
      row({
        source: 'cashier',
        transaction_id: '12',
        account_id: '12',
        action: 'ALLOCATION',
        amount: '50',
      }),
      row({
        source: 'cashier',
        transaction_id: '13',
        account_id: '12',
        action: 'RETURN',
        amount: '10',
      }),
      row({ amount: '7', maker_staff: '99' }),
      row({
        transaction_id: '91',
        resource_id: '91',
        result_resource: '91',
        audit_id: '89',
        action: 'WITHDRAWAL',
        amount: '3',
      }),
      row({
        transaction_id: '92',
        resource_id: '92',
        result_resource: '92',
        audit_id: '90',
        amount: '900',
      }),
      row({
        transaction_id: '95',
        resource_id: '95',
        result_resource: '95',
        audit_id: '91',
        amount: '800',
      }),
      row({ source: 'client', transaction_id: '93', action: null }),
      row({ transaction_id: '94', cash_payment: null }),
    ],
  };
  const review = await reviewCashierDay(identity, report, async (items) => {
    assert.deepEqual(
      items.map((v) => v.audit),
      ['88', '89', '90', '91'],
    );
    return items.map((v, i) => ({
      audit: v.audit,
      status: ['matched', 'matched', 'other_drawer', 'unavailable'][i],
    }));
  });
  assert.equal(review.confirmed_subtotal, '44');
  assert.equal(review.received, '7');
  assert.equal(review.paid, '3');
  assert.deepEqual(review.unresolved, [
    { reference: 'client:93', reason: 'native_evidence' },
    { reference: 'savings:94', reason: 'native_evidence' },
    { reference: 'savings:95', reason: 'original_drawer' },
  ]);
  assert.equal(review.coverage_complete, false);
  assert.equal(review.closed, false);
  const noLookup = async () => {
    throw Error('Lookup must not run');
  };
  await assert.rejects(
    reviewCashierDay(
      identity,
      { ...report, data: Array(201).fill(row({})) },
      noLookup,
    ),
    { code: 'SACCO_CASH_DAY_LIMIT' },
  );
  await assert.rejects(
    reviewCashierDay(
      identity,
      { ...report, data: [row({ cashier_id: '13' })] },
      noLookup,
    ),
    { code: 'INVALID_FINERACT_RESPONSE' },
  );
});
test('cross-office cash counts only with original drawer proof and changes the held fingerprint', async () => {
  const identity = {
    teller: '10',
    cashier: '12',
    staff: '22',
    currency: 'UGX',
    day: fixture.day,
  };
  const report = (office: string) => ({
    columnHeaders: [...raw().columnHeaders, { columnName: 'posting_office' }],
    data: [
      { row: [...raw({ amount: '7' }).data[0]!.row, office] },
      {
        row: [
          ...raw({ source: 'client', transaction_id: '93' }).data[0]!.row,
          '77',
        ],
      },
      {
        row: [
          ...raw({
            transaction_id: '94',
            transferred: 'true',
            reversed: 'true',
          }).data[0]!.row,
          '77',
        ],
      },
    ],
  });
  const matched = async () => [{ audit: '88', status: 'matched' }];
  const review = await reviewCashierDay(identity, report('55'), matched, true);
  assert.deepEqual(review.movements, [
    {
      reference: 'savings:9007199254740993',
      amount: '7',
      direction: 'in',
      posting_office: '55',
    },
  ]);
  assert.deepEqual(review.unresolved, [
    { reference: 'client:93', reason: 'native_evidence', posting_office: '77' },
    {
      reference: 'savings:94',
      reason: 'native_evidence',
      posting_office: '77',
    },
  ]);
  assert.notEqual(
    (await reviewCashierDay(identity, report('56'), matched, true))
      .evidence_hash,
    review.evidence_hash,
  );
  await assert.rejects(reviewCashierDay(identity, report(''), matched, true), {
    code: 'INVALID_FINERACT_RESPONSE',
  });
  const unknown = await reviewCashierDay(
    identity,
    report('55'),
    async () => [{ audit: '88', status: 'unavailable' }],
    true,
  );
  assert.equal(unknown.confirmed_subtotal, '0');
  assert.deepEqual(unknown.unresolved.at(-1), {
    reference: 'savings:9007199254740993',
    reason: 'original_drawer',
    posting_office: '55',
  });
  assert.equal(unknown.closed, false);
});

test('cashier evidence checks the installed report version and preserves branch-only installs', async () => {
  const oldPermissions = ['READ_REPORT', 'READ_Yapesa Cashier Day Evidence v1'];
  const newPermissions = [...oldPermissions, `READ_${cashierDayReport.name}`];
  for (const [permissions, expected] of [
    [oldPermissions, false],
    [newPermissions, true],
  ] as const) {
    const contract = allowedCashierDayReport(permissions)!;
    const calls: string[] = [];
    const request = async (_method: string, path: string) => {
      calls.push(path);
      if (path.startsWith('reports?'))
        return [{ id: '7', reportName: contract.name }];
      if (path === 'reports/7')
        return {
          reportName: contract.name,
          reportSql: contract.sql,
          reportType: 'Table',
          useReport: true,
        };
      return raw();
    };
    const result = await readCashierDayRows(request, permissions, '12', 'UGX');
    assert.equal(result.hasPostingOffice, expected);
    assert.equal(
      calls[2],
      `runreports/${encodeURIComponent(contract.name)}?R_cashierId=12&R_currencyCode=UGX`,
    );
  }
});
test('cash custody uses the original maker even when the approver created the native cash transaction', () => {
  const r = cashCustodyResult(raw(), 'savings', fixture.transaction_id, '12');
  assert.equal(r.maker, '33');
  assert.equal(r.checker, '44');
  assert.equal(r.transaction_creator, '44');
  assert.equal(r.belongs_to_drawer, true);
  assert.equal(r.transaction, '9007199254740993');
  assert.equal(r.closed, false);
  const other = cashCustodyResult(
    raw({ drawer_staff: '99' }),
    'savings',
    fixture.transaction_id,
    '12',
  );
  assert.equal(other.belongs_to_drawer, false);
  assert.notEqual(other.evidence_hash, r.evidence_hash);
  assert.match(r.evidence_hash, /^[a-f0-9]{64}$/);
});
test('teller custody scope rejects unrelated transactions even for their own drawer', () => {
  const evidence = cashCustodyResult(
    raw(),
    'savings',
    fixture.transaction_id,
    '12',
  );
  assert.equal(scopedCashCustody(evidence, ['teller'], '33', '22'), evidence);
  assert.equal(scopedCashCustody(evidence, ['manager'], '99', null), evidence);
  const other = cashCustodyResult(
    raw({ maker_staff: '99' }),
    'savings',
    fixture.transaction_id,
    '12',
  );
  assert.equal(scopedCashCustody(other, ['teller'], '44', '22'), other);
  assert.throws(() => scopedCashCustody(other, ['teller'], '55', '22'), {
    code: 'PERMISSION_DENIED',
  });
  assert.throws(() => scopedCashCustody(evidence, ['teller'], '33', '99'), {
    code: 'PERMISSION_DENIED',
  });
  assert.throws(() => scopedCashCustody(evidence, ['member'], '33', '22'), {
    code: 'PERMISSION_DENIED',
  });
});
test('missing, pending, ambiguous, unrelated, noncash, transferred and reversed movements cannot establish custody', () => {
  for (const change of [
    { audit_id: null },
    { command_status: '2' },
    { command_status: '4' },
    { command_status: '5' },
    { http_status: null },
    { http_status: '500' },
    { maker_id: '44' },
    { maker_staff: null },
    { transaction_creator: '55' },
    { cash_payment: 'false' },
    { cash_payment: null },
    { transferred: 'true' },
    { reversed: 'true' },
    { result_resource: '77' },
    { native_account: '9' },
    { result_account: null },
    { day: '2026-12-09' },
    { assignment_start: '2026-12-09' },
    { assignment_end: '2026-12-07' },
    { day: '2026-02-30' },
    { action: 'POSTINTEREST' },
    { amount: '1e3' },
    { cashier_id: '13' },
  ])
    denied(change);
  const ambiguous = raw();
  ambiguous.data.push(ambiguous.data[0]!);
  assert.throws(
    () => cashCustodyResult(ambiguous, 'savings', fixture.transaction_id, '12'),
    { code: 'SACCO_CASH_CUSTODY_UNVERIFIED' },
  );
  assert.throws(
    () =>
      cashCustodyResult(
        { ...raw(), data: [] },
        'savings',
        fixture.transaction_id,
        '12',
      ),
    { code: 'SACCO_CASH_CUSTODY_UNVERIFIED' },
  );
});
test('loan disbursement binds parent loan and transaction subresource; repayment binds transaction resource', () => {
  const change = {
    source: 'loan',
    action: 'DISBURSE',
    resource_id: '77',
    result_resource: '77',
    subresource_id: fixture.transaction_id,
    result_subresource: fixture.transaction_id,
  };
  const r = cashCustodyResult(
    raw(change),
    'loan',
    fixture.transaction_id,
    '12',
  );
  assert.equal(r.action, 'DISBURSE');
  for (const patch of [
    { resource_id: fixture.transaction_id },
    { result_resource: fixture.transaction_id },
    { subresource_id: '77' },
    { result_subresource: null },
  ])
    assert.throws(
      () =>
        cashCustodyResult(
          raw({ ...change, ...patch }),
          'loan',
          fixture.transaction_id,
          '12',
        ),
      { code: 'SACCO_CASH_CUSTODY_UNVERIFIED' },
    );
  assert.equal(
    cashCustodyResult(
      raw({ source: 'loan', action: 'REPAYMENT' }),
      'loan',
      fixture.transaction_id,
      '12',
    ).action,
    'REPAYMENT',
  );
});
test('custody reads require the exact native report definition and individual read permission', async () => {
  const paths: string[] = [];
  const request = async (method: string, path: string) => {
    assert.equal(method, 'GET');
    paths.push(path);
    if (path === 'reports?fields=id%2CreportName')
      return [{ id: '5', reportName: cashCustodyReport.name }];
    if (path === 'reports/5')
      return {
        reportName: cashCustodyReport.name,
        reportSql: cashCustodyReport.sql,
        reportType: 'Table',
        useReport: true,
      };
    return raw();
  };
  const permissions = ['READ_REPORT', `READ_${cashCustodyReport.name}`];
  for (const [source, txn, cashier] of [
    ['shares', '1', '12'],
    ['savings', '1 or true', '12'],
    ['savings', '1', '../12'],
  ])
    await assert.rejects(
      () => readCashCustody(request, permissions, source!, txn!, cashier!),
      { code: 'INVALID_SACCO_REFERENCE' },
    );
  await assert.rejects(
    () => readCashCustody(request, [], 'savings', fixture.transaction_id, '12'),
    { code: 'PERMISSION_DENIED' },
  );
  assert.equal(paths.length, 0);
  assert.equal(
    (
      await readCashCustody(
        request,
        permissions,
        'savings',
        fixture.transaction_id,
        '12',
      )
    ).maker,
    '33',
  );
  assert(paths.at(-1)?.includes('R_transactionId=9007199254740993'));
  await assert.rejects(
    () =>
      readCashCustody(
        async (method, path) =>
          path === 'reports/5'
            ? {
                reportName: cashCustodyReport.name,
                reportSql: 'select invented',
                reportType: 'Table',
                useReport: true,
              }
            : request(method, path),
        permissions,
        'savings',
        fixture.transaction_id,
        '12',
      ),
    { code: 'SACCO_REPORT_SETUP_CONFLICT' },
  );
});

test('hosted close needs the named tenant, private gateway, managed identity and complete native reports', () => {
  const endpoint = {
    url: 'https://fineract.example.test/',
    cashDayCloseTenants: ['pilot'],
  };
  const permissions = [
    `READ_${cashCloseReport.name}`,
    `READ_${cashierDayReport.name}`,
  ];
  assert.equal(
    cashCloseContract(endpoint, 'pilot', permissions, true, true),
    cashCloseReport,
  );
  assert.equal(
    cashCloseContract(endpoint, 'other', permissions, true, true),
    undefined,
  );
  assert.equal(
    cashCloseContract(endpoint, 'pilot', permissions, false, true),
    undefined,
  );
  assert.equal(
    cashCloseContract(endpoint, 'pilot', permissions, true, false),
    undefined,
  );
  assert.equal(
    cashCloseContract(
      endpoint,
      'pilot',
      [permissions[0]!, 'READ_Yapesa Cashier Day Evidence v2'],
      true,
      true,
    ),
    undefined,
  );
  assert.equal(
    cashCloseContract(
      endpoint,
      'pilot',
      ['READ_Yapesa Cash Close Evidence v1', permissions[1]!],
      true,
      true,
    ),
    undefined,
  );
});
