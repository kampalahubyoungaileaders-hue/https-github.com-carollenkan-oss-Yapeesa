import test from 'node:test';
import assert from 'node:assert/strict';
import { admissionScope } from './sacco-admission.js';
import { saccoOperations } from './sacco-catalog.js';
const op = (id: string) => saccoOperations.find((x) => x.id === id)!;
test('admission records exact native references and operation dates, not financial or personal payload', () => {
  assert.deepEqual(
    admissionScope(
      { officeId: '1', staffId: '9007199254740993' },
      op('savings.deposit'),
      { record: '9007199254740995', sub_record: '77' },
      {
        transactionDate: '2026-12-12',
        transactionAmount: '15.20',
        note: 'private',
      },
    ),
    {
      office: '1',
      staff: '9007199254740993',
      record: '9007199254740995',
      dates: { transactionDate: '2026-12-12' },
    },
  );
  assert.deepEqual(
    admissionScope(
      { officeId: '1', staffId: undefined },
      op('member.create'),
      {},
      {
        submittedOnDate: '2026-12-12',
        dateOfBirth: '1990-02-03',
        firstname: 'private',
      },
    ),
    { office: '1', dates: { submittedOnDate: '2026-12-12' } },
  );
});
test('unknown identity remains unknown; native checker retains audit reference without assuming maker identity', () => {
  assert.deepEqual(
    admissionScope(
      { officeId: null, staffId: 12 },
      op('checker.approve'),
      { record: '5' },
      {},
    ),
    { record: '5', dates: {} },
  );
});
