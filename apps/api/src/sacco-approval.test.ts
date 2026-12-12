import test from 'node:test';
import assert from 'node:assert/strict';
import {
  independentCommand,
  independentOperations,
  independentFingerprint,
} from './sacco-approval.js';
const input = {
  operation: 'share.apply',
  values: {
    clientId: '1',
    productId: '2',
    savingsAccountId: '3',
    submittedDate: '2026-11-01',
    applicationDate: '2026-11-01',
    requestedShares: '10',
  },
};
test('independent client closure binds the client, date and reason and requires a manager', () => {
  const close = {
    operation: 'member.close',
    record: '9007199254740993',
    values: { closureDate: '2026-12-08', closureReasonId: '12' },
  };
  const approved = independentCommand(close, ['manager'], ['CLOSE_CLIENT']);
  assert.equal(approved.path, 'clients/9007199254740993?command=close');
  assert.equal(approved.body['dateFormat'], 'yyyy-MM-dd');
  for (const [command, roles, permissions] of [
    [close, ['teller'], ['CLOSE_CLIENT']],
    [close, ['manager'], []],
    [{ ...close, record: '../1' }, ['manager'], ['CLOSE_CLIENT']],
    [
      { ...close, values: { ...close.values, force: 'true' } },
      ['manager'],
      ['CLOSE_CLIENT'],
    ],
  ] as const)
    assert.throws(() =>
      independentCommand(command, [...roles], [...permissions]),
    );
  assert.notEqual(
    independentFingerprint(approved),
    independentFingerprint(
      independentCommand(
        { ...close, record: '2' },
        ['manager'],
        ['CLOSE_CLIENT'],
      ),
    ),
  );
});
test('independent approval accepts only reviewed operations, roles, native permissions and exact fields', () => {
  const result = independentCommand(input, ['teller'], ['CREATE_SHAREACCOUNT']);
  assert.equal(result.path, 'accounts/share');
  assert.equal(result.body['requestedShares'], '10');
  for (const [command, roles, permissions] of [
    [
      { ...input, operation: 'savings.deposit' },
      ['teller'],
      ['DEPOSIT_SAVINGSACCOUNT'],
    ],
    [input, ['member'], ['CREATE_SHAREACCOUNT']],
    [input, ['teller'], []],
    [{ ...input, record: '../users' }, ['teller'], ['CREATE_SHAREACCOUNT']],
    [
      { ...input, values: { ...input.values, username: 'forbidden' } },
      ['teller'],
      ['CREATE_SHAREACCOUNT'],
    ],
  ] as const)
    assert.throws(() =>
      independentCommand(command, [...roles], [...permissions]),
    );
  assert(!independentOperations.has('checker.approve'));
  assert(!independentOperations.has('loan.disburse'));
});
test('approved dividend command binds both native resource IDs and PUT', () => {
  const result = independentCommand(
    {
      operation: 'dividend.approve',
      record: '12',
      sub_record: '34',
      values: {},
    },
    ['manager'],
    ['APPROVE_DIVIDEND_SHAREPRODUCT'],
  );
  assert.equal(result.operation.method, 'PUT');
  assert.equal(result.path, 'shareproduct/12/dividend/34?command=approve');
  assert.throws(() =>
    independentCommand(
      {
        operation: 'dividend.approve',
        record: '12',
        sub_record: '../34',
        values: {},
      },
      ['manager'],
      ['APPROVE_DIVIDEND_SHAREPRODUCT'],
    ),
  );
});
test('approved teller extension binds cashier parent, amount, role and native operation', () => {
  const input = {
    operation: 'cashier.settle',
    record: '9007199254740993',
    sub_record: '9007199254740994',
    values: {
      currencyCode: 'UGX',
      txnDate: '2026-12-06',
      txnAmount: '12.34',
      txnNote: 'Synthetic return',
    },
  };
  const command = independentCommand(
    input,
    ['teller'],
    ['SETTLECASHFROMCASHIER_TELLER'],
  );
  assert.equal(
    command.path,
    'tellers/9007199254740993/cashiers/9007199254740994/settle',
  );
  assert.notEqual(
    independentFingerprint(command),
    independentFingerprint(
      independentCommand(
        { ...input, sub_record: '5' },
        ['teller'],
        ['SETTLECASHFROMCASHIER_TELLER'],
      ),
    ),
  );
  assert.throws(() =>
    independentCommand(
      input,
      ['loan_officer'],
      ['SETTLECASHFROMCASHIER_TELLER'],
    ),
  );
  assert.throws(() =>
    independentCommand(
      { ...input, sub_record: '../5' },
      ['teller'],
      ['SETTLECASHFROMCASHIER_TELLER'],
    ),
  );
});

test('native command fingerprint binds method, path and exact monetary inputs', () => {
  const a = independentCommand(input, ['teller'], ['CREATE_SHAREACCOUNT']);
  const b = independentCommand(
    { ...input, values: { ...input.values, requestedShares: '11' } },
    ['teller'],
    ['CREATE_SHAREACCOUNT'],
  );
  assert.notEqual(independentFingerprint(a), independentFingerprint(b));
  assert.notEqual(
    independentFingerprint(a),
    independentFingerprint({ ...a, path: a.path + '/1' }),
  );
  assert.notEqual(
    independentFingerprint(a),
    independentFingerprint({
      ...a,
      operation: { ...a.operation, method: 'PUT' },
    }),
  );
  assert.equal(
    independentFingerprint(a),
    independentFingerprint(
      independentCommand(input, ['teller'], ['CREATE_SHAREACCOUNT']),
    ),
  );
});
