import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cashCustodyReport,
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
