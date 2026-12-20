import test from 'node:test';
import assert from 'node:assert/strict';
import { commandFingerprint } from './sacco-admission.js';
import {
  pendingApprovalReport,
  pendingApprovalPermission,
  recoverPendingApprovals,
} from './sacco-pending-recovery.js';
import type { Fineract } from './fineract.js';

const requestId = '00000000-0000-4000-8000-000000000010';
const person = '00000000-0000-4000-8000-000000000011';
const user = { person, engineUser: '9' };
const amount = { transactionAmount: '900719925474099300.25' };
const candidate = ['7', requestId, '8', '1', '42', 'DEPOSIT_SAVINGSACCOUNT'];
const approval = { id: '7', commandAsJson: JSON.stringify(amount) };
const permissions = [
  'READ_REPORT',
  pendingApprovalPermission,
  'DEPOSIT_SAVINGSACCOUNT_CHECKER',
];
const admission = {
  request_id: requestId,
  actor_id: '00000000-0000-4000-8000-000000000012',
  actor_name: 'Fixture teller',
  maker: '8',
  office: '1',
  account: '42',
  operation: 'savings.deposit',
  request_hash: commandFingerprint(
    'savings.deposit',
    'savingsaccounts/42/transactions?command=deposit',
    amount,
    null,
  ),
};
function reader(rows: string[][], sql = pendingApprovalReport.sql as string) {
  const request: Fineract['request'] = async (method, path) => {
    assert.equal(method, 'GET');
    if (path === 'reports?fields=id%2CreportName')
      return [{ id: '5', reportName: pendingApprovalReport.name }];
    if (path === 'reports/5')
      return {
        reportName: pendingApprovalReport.name,
        reportSql: sql,
        reportType: 'Table',
        useReport: true,
      };
    assert.equal(
      path,
      `runreports/${encodeURIComponent(pendingApprovalReport.name)}`,
    );
    return {
      columnHeaders: [
        'audit_id',
        'request_id',
        'maker_id',
        'maker_office',
        'account_id',
        'permission',
      ].map((columnName) => ({ columnName })),
      data: rows.map((row) => ({ row })),
    };
  };
  return request;
}
test('recovers the one exact pending command and preserves independent checking', async () => {
  const load = async (references: string[]) => {
    assert.deepEqual(references, [requestId]);
    return [admission];
  };
  const result = await recoverPendingApprovals(
    reader([candidate]),
    permissions,
    [approval],
    user,
    load,
  );
  assert.equal(result.length, 1);
  assert.equal(result[0]?.id, '7');
  assert.equal(result[0]?.original_request, requestId);
  assert.equal(result[0]?.can_check, true);
  assert.deepEqual(result[0]?.values, amount);
  for (const self of [
    { ...user, engineUser: '8' },
    { ...user, person: admission.actor_id },
  ]) {
    const queue = await recoverPendingApprovals(
      reader([candidate]),
      permissions,
      [approval],
      self,
      load,
    );
    assert.equal(queue[0]?.can_check, false);
  }
});

test('recovery refuses altered evidence, missing permission and duplicate native keys', async () => {
  for (const patch of [
    { request_hash: 'a'.repeat(64) },
    { account: '43' },
    { office: '2' },
    { maker: '99' },
    { operation: 'loan.repay' },
  ])
    assert.deepEqual(
      await recoverPendingApprovals(
        reader([candidate]),
        permissions,
        [approval],
        user,
        async () => [{ ...admission, ...patch }],
      ),
      [],
    );
  const noLookup = async () => {
    throw Error('Pending evidence rejected before admission lookup');
  };
  assert.deepEqual(
    await recoverPendingApprovals(
      reader([candidate, ['6', ...candidate.slice(1)]]),
      permissions,
      [approval],
      user,
      noLookup,
    ),
    [],
  );
  assert.deepEqual(
    await recoverPendingApprovals(
      reader([candidate]),
      permissions.slice(0, 2),
      [approval],
      user,
      noLookup,
    ),
    [],
  );
  await assert.rejects(
    recoverPendingApprovals(
      reader([candidate], 'changed definition'),
      permissions,
      [approval],
      user,
      noLookup,
    ),
    { code: 'SACCO_REPORT_SETUP_CONFLICT' },
  );
});
